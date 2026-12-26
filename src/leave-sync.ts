import { type Claim, type ClaimFlag, Claims, RECOVER_AFTER_MINUTES } from "./claims.ts";
import { callAllowance } from "./connecteam/call-allowance.ts";
import { ConnecteamClient } from "./connecteam/client.ts";
import { pollWindow } from "./connecteam/poll-window.ts";
import { ehCallPace } from "./eh/call-pace.ts";
import { EhClient } from "./eh/client.ts";
import { ehMarker, hasEhMarker } from "./eh-marker.ts";
import { type EmployeeMatch, matchEmployees } from "./employee-matching.ts";
import {
  type HeldRequest,
  type Hold,
  type HoldReason,
  type SkippedRequest,
  type SkipReason,
  saveFindings,
} from "./findings.ts";
import type { EmployeeJob } from "./index.ts";
import { checkRequest, FIRST_ROUND } from "./leave-check.ts";
import { type Candidate, checkSafety } from "./leave-safety.ts";
import { leaveTypeMapping } from "./leave-type-mapping.ts";
import { payrollIdSource } from "./payroll-id-source.ts";
import { failureReason, type Result } from "./result.ts";
import { requestsToSend } from "./send-leave.ts";

/** The most messages Queues takes at once. */
const QUEUE_BATCH = 100;

/**
 * The most people one poll checks against EH, at 3 calls each: about 2.5 minutes
 * of the 5 before the next poll (ADR-0026).
 */
const PEOPLE_PER_POLL = 200;
const POLL_MS = 5 * 60_000;

interface Assessment {
  /** Every request read, whatever its status. */
  seen: string[];
  alreadyClaimed: number;
  /** Nothing wrong so far, in the order to send them. Not checked against EH yet. */
  candidates: Candidate[];
  /** Their own hours can't be right, so there's nothing to check against EH. */
  held: HeldRequest[];
  skipped: SkippedRequest[];
}

/**
 * The Reconciliation poll: queues a create job for each employee with leave to
 * send or a Claim to recover, and records the requests that are skipped or held.
 * It sends nothing to EH itself. Throws, judging nobody, when a list can't be
 * read or a setting is bad (ADR-0027).
 */
export async function pollLeave(env: Env): Promise<void> {
  // First, and with nothing but D1: a bad setting mustn't strand a Claim.
  await queueJobs(env, await new Claims(env.DB).usersWithUnanswered(RECOVER_AFTER_MINUTES));

  const readAt = new Date(Date.now()).toISOString();
  const switchedOn = requestsToSend(env.SEND_LEAVE);
  const { seen, alreadyClaimed, candidates, skipped, held } = await assess(env);
  // Those that may be sent go first, or one that never will could use up the balance.
  const isOn = ({ leave }: Candidate) => switchedOn.has(leave.requestId);
  const inOrder = [...candidates.filter(isOn), ...candidates.filter((one) => !isOn(one))];
  const checked = thisPollsShare(inOrder);
  const verdicts = await checkSafety(ehClient(env), new Claims(env.DB), checked);

  const safe: Candidate[] = [];
  const notJudged = inOrder.filter((one) => !checked.includes(one));
  const couldNotCheck: { requestId: string; why: string }[] = [];
  for (const candidate of checked) {
    const { leave } = candidate;
    const verdict = verdicts.get(leave.requestId);
    if (verdict?.outcome === "safe") safe.push(candidate);
    else if (verdict?.outcome === "held") held.push(heldRequest(candidate, verdict.holds));
    else {
      notJudged.push(candidate);
      couldNotCheck.push({ requestId: leave.requestId, why: verdict?.why ?? "no verdict" });
    }
  }
  const notJudgedIds = notJudged.map(({ leave }) => leave.requestId);
  await saveFindings(env.DB, { seen, skipped, held, notJudged: notJudgedIds, readAt });

  const toSend = safe.filter(isOn);
  const users = new Set(toSend.map(({ leave }) => leave.connecteamUserId));
  await queueJobs(env, [...users]);
  if (couldNotCheck.length > 0)
    log("warn", "Some leave couldn't be checked, so its holds are unchanged", { couldNotCheck });
  log("log", "Reconciliation poll", {
    requests: seen.length,
    alreadyClaimed,
    canBeSent: safe.length,
    switchedOn: toSend.length,
    jobsQueued: users.size,
    held: held.length,
    heldFor: countBy(held.flatMap(({ holds }) => holds.map(({ reason }) => reason))),
    skipped: countBy(skipped.map(({ reason }) => reason)),
    notJudged: notJudged.length,
    leftForLater: inOrder.length - checked.length,
  });
}

/**
 * One employee's create job: recovers their unanswered Claims, then sends each
 * request that has no Claim and is still safe. It reads everything again, because
 * its message may be old (ADR-0024). Run it in the employee's own object.
 */
export async function createLeaveFor(connecteamUserId: number, env: Env): Promise<void> {
  const claims = new Claims(env.DB);
  const eh = ehClient(env);
  await recover(claims, eh, connecteamUserId);

  const switchedOn = requestsToSend(env.SEND_LEAVE);
  if (switchedOn.size === 0) return;
  const tried = new Set<string>();
  for (;;) {
    // Read again for each one: a create takes time, and approval or an end date can change.
    const { candidates } = await assess(env, connecteamUserId);
    const left = candidates.filter(
      ({ leave: { requestId } }) => switchedOn.has(requestId) && !tried.has(requestId),
    );
    const [next] = left;
    if (!next) return;
    tried.add(next.leave.requestId);
    await sendIfSafe(env, claims, eh, next);
    if (left.length === 1) return;
  }
}

/** Checks one request against EH as it is now, after any create before it, then sends it. */
async function sendIfSafe(env: Env, claims: Claims, eh: EhClient, candidate: Candidate) {
  const { requestId } = candidate.leave;
  const readAt = new Date(Date.now()).toISOString();
  const verdict = (await checkSafety(eh, claims, [candidate])).get(requestId);
  if (verdict?.outcome !== "safe" && verdict?.outcome !== "held") {
    log("warn", "Leave not sent this time: it couldn't be checked", {
      requestId,
      why: verdict?.why,
    });
    return;
  }
  const holds = verdict.outcome === "held" ? verdict.holds : [];
  // Before the Claim, so a hold is never left on leave that was sent.
  await saveFindings(env.DB, {
    seen: [requestId],
    skipped: [],
    held: holds.length > 0 ? [heldRequest(candidate, holds)] : [],
    notJudged: [],
    readAt,
  });
  if (holds.length > 0)
    log("log", "Leave held", { requestId, reasons: holds.map(({ reason }) => reason) });
  else await send(claims, eh, candidate);
}

function heldRequest({ leave }: Pick<Candidate, "leave">, holds: Hold[]): HeldRequest {
  const { requestId, round, connecteamUserId } = leave;
  return { requestId, round, connecteamUserId, holds };
}

/**
 * Everyone's requests, or those of `PEOPLE_PER_POLL` people when there are more.
 * The turn moves on each poll, so everybody is reached.
 */
function thisPollsShare(candidates: Candidate[]): Candidate[] {
  const people = [...new Set(candidates.map(({ employee }) => employee.id))].sort((a, b) => a - b);
  if (people.length <= PEOPLE_PER_POLL) return candidates;
  const from = (Math.floor(Date.now() / POLL_MS) * PEOPLE_PER_POLL) % people.length;
  const chosen = new Set([...people, ...people].slice(from, from + PEOPLE_PER_POLL));
  return candidates.filter(({ employee }) => chosen.has(employee.id));
}

/** Creates one EH leave record, unless another run has its Claim. Never add a retry here. */
async function send(claims: Claims, eh: EhClient, { leave, employee }: Candidate) {
  const ehEmployeeId = employee.id;
  const claim = await claims.take(leave, ehEmployeeId);
  if (!claim) return;
  const result = await eh.createLeave({
    employeeId: ehEmployeeId,
    leaveCategoryId: leave.leaveCategoryId,
    fromDate: leave.startDate,
    toDate: leave.endDate,
    hours: leave.hours,
    notes: ehMarker(leave.requestId, leave.round),
  });
  const about = { requestId: leave.requestId, round: leave.round };
  if (result.outcome === "created") {
    await saveRecord(claims, claim, result.record);
  } else if (result.outcome === "unknown") {
    log("error", "No clear answer from EH; not sent again", { ...about, status: result.status });
  } else if (result.status === null) {
    await claims.release(claim);
    log("warn", "Leave not sent this time: no call was made to EH", about);
  } else {
    await flag(claims, claim, "refused", result.status);
  }
}

/** Looks in EH for each create whose outcome isn't known. It never creates anything. */
async function recover(claims: Claims, eh: EhClient, connecteamUserId: number): Promise<void> {
  const unanswered = await claims.unanswered(connecteamUserId, RECOVER_AFTER_MINUTES);
  // By the employee each was sent to, who may not be who the user matches now.
  for (const [ehEmployeeId, sent] of Map.groupBy(unanswered, (claim) => claim.ehEmployeeId)) {
    const records = await eh.listLeaveRecords(ehEmployeeId);
    if (records.outcome !== "ok") {
      const requestIds = sent.map(({ requestId }) => requestId);
      const reason = failureReason(records);
      log("warn", "Couldn't look for unanswered leave in EH", { requestIds, reason });
      continue;
    }
    for (const claim of sent) {
      const [record, ...others] = records.data.filter(({ notes }) =>
        hasEhMarker(notes, claim.requestId, claim.round),
      );
      if (!record) await flag(claims, claim, "not_found");
      else if (others.length > 0) await flag(claims, claim, "found_twice");
      else if (await claims.hasRecord(record.id)) await flag(claims, claim, "record_taken");
      else await saveRecord(claims, claim, record);
    }
  }
}

async function saveRecord(claims: Claims, claim: Claim, record: { id: number; status: string }) {
  const problem = record.status === "Approved" ? null : "not_approved";
  // Logged first, so EH's answer isn't lost if D1 fails.
  if (problem) logFlag(claim, problem);
  else log("log", "Leave is in EH", { requestId: claim.requestId, round: claim.round });
  await claims.saveRecord(claim, record.id, problem);
}

async function flag(claims: Claims, claim: Claim, why: ClaimFlag, ehStatus: number | null = null) {
  logFlag(claim, why, ehStatus); // First, so EH's answer isn't lost if D1 fails.
  await claims.flag(claim, why, ehStatus);
}

/**
 * Reads the Leave requests, one person's or everyone's, and sorts those without
 * a Claim by what Connecteam and the matching say. Reads the lists of people only
 * when a request needs them.
 */
async function assess(env: Env, connecteamUserId?: number): Promise<Assessment> {
  const mapping = leaveTypeMapping();
  const source = payrollIdSource(env.PAYROLL_ID_SOURCE);
  const connecteam = new ConnecteamClient({
    apiKey: env.CONNECTEAM_API_KEY,
    work: "leave",
    allowance: callAllowance(env),
  });

  const today = new Date(Date.now()).toISOString().slice(0, 10);
  const requests = dataOrStop(
    "Connecteam's Leave requests",
    await connecteam.listLeaveRequests({
      ...pollWindow(today),
      ...(connecteamUserId !== undefined && { userId: connecteamUserId }),
    }),
  ).filter(({ userId }) => connecteamUserId === undefined || userId === connecteamUserId);
  const seen = requests.map(({ id }) => id);
  const claimed = await new Claims(env.DB).claimedAmong(seen);

  const skipped: SkippedRequest[] = [];
  const skip = (requestId: string, connecteamUserId: number, reason: SkipReason) =>
    skipped.push({ requestId, connecteamUserId, reason });
  const toMatch = [];
  for (const request of requests.filter(({ id }) => !claimed.has(id))) {
    const check = checkRequest(request, mapping);
    if (check.outcome === "skip") skip(request.id, request.userId, check.reason);
    else if (check.outcome !== "ignore") toMatch.push({ request, check });
  }

  const candidates: Candidate[] = [];
  const held: HeldRequest[] = [];
  if (toMatch.length > 0) {
    const [users, employees] = await Promise.all([
      connecteam.listUsers(),
      ehClient(env).listEmployees(),
    ]);
    const matches = matchEmployees(
      dataOrStop("Connecteam's users", users),
      dataOrStop("EH's employees", employees),
      source,
    );
    if (matches.outcome === "unusable")
      throw new Error(`Employees can't be matched: ${matches.reason}`);
    for (const { request, check } of toMatch) {
      const { id: requestId, userId: connecteamUserId } = request;
      const match = matches.people.get(connecteamUserId);
      if (match?.outcome !== "matched") skip(requestId, connecteamUserId, whyNotMatched(match));
      else if (check.outcome === "ok")
        candidates.push({ leave: check.leave, employee: match.employee });
      else held.push({ requestId, round: FIRST_ROUND, connecteamUserId, holds: [check.hold] });
    }
  }
  // The poll and the job must agree on who comes first when only some fit.
  const order = ({ leave }: Candidate) =>
    `${leave.startDate} ${leave.startTime} ${leave.requestId}`;
  candidates.sort((a, b) => (order(a) < order(b) ? -1 : 1));
  return { seen, alreadyClaimed: claimed.size, candidates, held, skipped };
}

function whyNotMatched(
  match: Exclude<EmployeeMatch, { outcome: "matched" }> | undefined,
): SkipReason {
  if (!match) return "user_not_found";
  return match.outcome === "archived" ? "archived" : match.reason;
}

function ehClient(env: Env): EhClient {
  return new EhClient({
    apiKey: env.EH_API_KEY,
    businessId: env.EH_BUSINESS_ID,
    work: "leave",
    pace: ehCallPace(env),
  });
}

/** The list, or an error that stops the run. It leaves out `detail`, which could name a person. */
function dataOrStop<T>(what: string, result: Result<T>): T {
  if (result.outcome === "ok") return result.data;
  throw new Error(`${what} couldn't be read: ${failureReason(result)}`);
}

async function queueJobs(env: Env, connecteamUserIds: number[]): Promise<void> {
  for (let from = 0; from < connecteamUserIds.length; from += QUEUE_BATCH) {
    const some = connecteamUserIds.slice(from, from + QUEUE_BATCH);
    const messages = some.map((id): { body: EmployeeJob } => ({ body: { connecteamUserId: id } }));
    await env.CREATE_LEAVE_QUEUE.sendBatch(messages);
  }
}

function countBy<Reason extends SkipReason | HoldReason>(reasons: Reason[]) {
  const counts: Partial<Record<Reason, number>> = {};
  for (const reason of reasons) counts[reason] = (counts[reason] ?? 0) + 1;
  return counts;
}

function logFlag(claim: Claim, why: ClaimFlag, status: number | null = null): void {
  const { requestId, round } = claim;
  log("error", "A person must check this leave in EH", { requestId, round, flag: why, status });
}

/** Logs are kept: no names, Payroll IDs, CT User IDs (which can be Payroll IDs), notes or `detail`. */
function log(level: "log" | "warn" | "error", what: string, about: Record<string, unknown>): void {
  console[level](JSON.stringify({ message: what, ...about }));
}
