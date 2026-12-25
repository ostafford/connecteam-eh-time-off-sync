import { type Claim, type ClaimFlag, Claims } from "./claims.ts";
import { callAllowance } from "./connecteam/call-allowance.ts";
import { ConnecteamClient } from "./connecteam/client.ts";
import { pollWindow } from "./connecteam/poll-window.ts";
import { ehCallPace } from "./eh/call-pace.ts";
import { EhClient } from "./eh/client.ts";
import { ehMarker, hasEhMarker } from "./eh-marker.ts";
import { type EmployeeMatch, matchEmployees } from "./employee-matching.ts";
import type { EmployeeJob } from "./index.ts";
import { checkRequest, type LeaveToSend } from "./leave-check.ts";
import { leaveTypeMapping } from "./leave-type-mapping.ts";
import { payrollIdSource } from "./payroll-id-source.ts";
import { failureReason, type Result } from "./result.ts";
import { requestsToSend } from "./send-leave.ts";
import { type SkippedRequest, type SkipReason, saveSkipped } from "./skipped-requests.ts";

/**
 * How old an unanswered Claim must be before recovery judges it. A create ends
 * within 3 minutes of its Claim, so none is still on its way.
 */
const RECOVER_AFTER_MINUTES = 10;
/** The most messages Queues takes at once. */
const QUEUE_BATCH = 100;

interface Sendable {
  leave: LeaveToSend;
  ehEmployeeId: number;
}

interface Assessment {
  /** Every request read, whatever its status. */
  seen: string[];
  alreadyClaimed: number;
  canBeSent: Sendable[];
  skipped: SkippedRequest[];
}

/**
 * The Reconciliation poll: queues a create job for each employee with leave to
 * send or a Claim to recover, and records the requests that can't be sent. It
 * sends nothing to EH itself. Throws, judging nobody, when a list can't be read
 * or a setting is bad (ADR-0027).
 */
export async function pollLeave(env: Env): Promise<void> {
  // First, and with nothing but D1: a bad setting mustn't strand a Claim.
  await queueJobs(env, await new Claims(env.DB).usersWithUnanswered(RECOVER_AFTER_MINUTES));

  const switchedOn = requestsToSend(env.SEND_LEAVE);
  const { seen, alreadyClaimed, canBeSent, skipped } = await assess(env);
  await saveSkipped(env.DB, seen, skipped);

  const toSend = canBeSent.filter(({ leave }) => switchedOn.has(leave.requestId));
  const users = new Set(toSend.map(({ leave }) => leave.connecteamUserId));
  await queueJobs(env, [...users]);
  log("log", "Reconciliation poll", {
    requests: seen.length,
    alreadyClaimed,
    canBeSent: canBeSent.length,
    switchedOn: toSend.length,
    jobsQueued: users.size,
    skipped: countBy(skipped.map(({ reason }) => reason)),
  });
}

/**
 * One employee's create job: recovers their unanswered Claims, then sends each
 * request that has no Claim. It reads everything again, because its message may
 * be old (ADR-0024). Run it in the employee's own object.
 */
export async function createLeaveFor(connecteamUserId: number, env: Env): Promise<void> {
  const claims = new Claims(env.DB);
  const eh = ehClient(env);
  await recover(claims, eh, connecteamUserId);

  const switchedOn = requestsToSend(env.SEND_LEAVE);
  if (switchedOn.size === 0) return;
  const { canBeSent } = await assess(env, connecteamUserId);
  for (const sendable of canBeSent)
    if (switchedOn.has(sendable.leave.requestId)) await send(claims, eh, sendable);
}

/** Creates one EH leave record, unless another run has its Claim. Never add a retry here. */
async function send(claims: Claims, eh: EhClient, { leave, ehEmployeeId }: Sendable) {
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
 * a Claim into what can be sent and what can't. Reads the lists of people only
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
  const sound: LeaveToSend[] = [];
  for (const request of requests.filter(({ id }) => !claimed.has(id))) {
    const check = checkRequest(request, mapping);
    if (check.outcome === "ok") sound.push(check.leave);
    if (check.outcome === "skip") skip(request.id, request.userId, check.reason);
  }

  const canBeSent: Sendable[] = [];
  if (sound.length > 0) {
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
    for (const leave of sound) {
      const match = matches.people.get(leave.connecteamUserId);
      if (match?.outcome === "matched") canBeSent.push({ leave, ehEmployeeId: match.employee.id });
      else skip(leave.requestId, leave.connecteamUserId, whyNotMatched(match));
    }
  }
  return { seen, alreadyClaimed: claimed.size, canBeSent, skipped };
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

function countBy(reasons: SkipReason[]): Partial<Record<SkipReason, number>> {
  const counts: Partial<Record<SkipReason, number>> = {};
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
