import { type Claims, RECOVER_AFTER_MINUTES, type SentLeave } from "./claims.ts";
import type { EhClient } from "./eh/client.ts";
import type { LeaveBalance, LeaveRecord, PayRunLeave } from "./eh/types.ts";
import { markedRounds } from "./eh-marker.ts";
import type { Hold } from "./findings.ts";
import type { LeaveToSend } from "./leave-check.ts";
import { failureReason, type Result } from "./result.ts";

/**
 * How long an earlier create may stay unclear before the leave waiting for it is
 * held: until recovery may judge it, and 5 minutes for a poll to start that.
 */
const UNCLEAR_AFTER_MS = (RECOVER_AFTER_MINUTES + 5) * 60_000;
/** How many people to read from EH at once. The shared pace still spaces the calls (ADR-0026). */
const PEOPLE_AT_ONCE = 4;

export interface Candidate {
  leave: LeaveToSend;
  employee: { id: number; endDate: string | null };
}

export type Verdict =
  | { outcome: "safe" }
  | { outcome: "held"; holds: Hold[] }
  /** EH couldn't be read in full, or an earlier create is still being settled. Say nothing, send nothing. */
  | { outcome: "not_judged"; why: string };

/** What was read about one employee. */
interface Facts {
  records: LeaveRecord[];
  claims: SentLeave[];
  payRunLeave: PayRunLeave[];
  balances: LeaveBalance[];
  /** By `estimateKey`. Null when EH gives none. */
  estimates: Map<string, number | null>;
}

/**
 * Checks leave against EH as it is now: end date, overlap, balance, the day's
 * hours, EH markers and unclear Claims (ADR-0028). It finds every reason to hold
 * each request, by request ID. One employee's requests are checked in the order
 * given, as if each one that passes is sent. It writes nothing, and never throws
 * for EH.
 */
export async function checkSafety(
  eh: EhClient,
  claims: Claims,
  candidates: Candidate[],
): Promise<Map<string, Verdict>> {
  const verdicts = new Map<string, Verdict>();
  const people = Map.groupBy(candidates, ({ employee }) => employee.id);
  const giveUpOn = (employeeId: number, why: string) => {
    for (const { leave } of people.get(employeeId) ?? [])
      verdicts.set(leave.requestId, { outcome: "not_judged", why });
    people.delete(employeeId);
  };

  // The order matters. Leave moves from the records into a draft pay run, then
  // out of the balance, so read this way round a move is counted twice and
  // holds. The other way round, it would be missed.
  const facts = new Map<number, Pick<Facts, "records" | "estimates">>();
  await fewAtATime([...people], async ([employeeId, theirs]) => {
    const found = await readRecordsAndEstimates(eh, employeeId, theirs);
    if (found.outcome === "ok") facts.set(employeeId, found.data);
    else giveUpOn(employeeId, `EH's leave or estimate: ${failureReason(found)}`);
  });
  // After the records, so a record made in between is a missing one, not a stranger's.
  const sent = Map.groupBy(await claims.sentTo([...people.keys()]), (one) => one.ehEmployeeId);
  if (people.size === 0) return verdicts;

  const payRunLeave = await eh.listUnfinalisedPayRunLeave();
  if (payRunLeave.outcome !== "ok") {
    for (const employeeId of [...people.keys()])
      giveUpOn(employeeId, `EH's pay runs: ${failureReason(payRunLeave)}`);
    return verdicts;
  }

  await fewAtATime([...people], async ([employeeId, theirs]) => {
    const read = facts.get(employeeId);
    if (!read) return; // It has its verdict: it couldn't be read.
    const balances = await eh.listLeaveBalances(employeeId);
    if (balances.outcome !== "ok")
      return giveUpOn(employeeId, `EH's balances: ${failureReason(balances)}`);
    judge(theirs, verdicts, {
      ...read,
      claims: sent.get(employeeId) ?? [],
      payRunLeave: payRunLeave.data.filter((line) => line.employeeId === employeeId),
      balances: balances.data,
    });
  });
  return verdicts;
}

async function readRecordsAndEstimates(
  eh: EhClient,
  employeeId: number,
  candidates: Candidate[],
): Promise<Result<Pick<Facts, "records" | "estimates">>> {
  const records = await eh.listLeaveRecords(employeeId);
  if (records.outcome !== "ok") return records;
  const estimates: Facts["estimates"] = new Map();
  for (const { leave } of candidates) {
    const key = estimateKey(leave);
    if (estimates.has(key)) continue;
    const estimate = await eh.estimateLeave({
      employeeId,
      leaveCategoryId: leave.leaveCategoryId,
      fromDate: leave.startDate,
      toDate: leave.endDate,
    });
    if (estimate.outcome !== "ok") return estimate;
    estimates.set(key, estimate.data.hours);
  }
  return { outcome: "ok", data: { records: records.data, estimates } };
}

function judge(candidates: Candidate[], verdicts: Map<string, Verdict>, facts: Facts): void {
  const { records, claims } = facts;
  const inEh = new Set(records.map(({ id }) => id));
  const unclear = claims.filter(({ ehRecordId, flag }) =>
    ehRecordId === null ? flag === null : !inEh.has(ehRecordId),
  );
  const settling = unclear.some(
    ({ claimedAt }) => Date.now() - Date.parse(claimedAt) < UNCLEAR_AFTER_MS,
  );

  for (const { leave, employee } of candidates) {
    if (settling) {
      const why = "an earlier create for this employee isn't settled yet";
      verdicts.set(leave.requestId, { outcome: "not_judged", why });
      continue;
    }
    const holds: Hold[] = [
      ...endDateHold(leave, employee.endDate),
      ...markerHold(leave, records),
      ...(unclear.length > 0
        ? [
            {
              reason: "earlier_leave_unclear" as const,
              figures: { requestIds: unclear.map(({ requestId }) => requestId) },
            },
          ]
        : []),
      ...sameDayHolds(leave, facts),
      ...balanceHold(leave, facts),
    ];
    verdicts.set(
      leave.requestId,
      holds.length > 0 ? { outcome: "held", holds } : { outcome: "safe" },
    );
    if (holds.length === 0) assumeSent(leave, employee.id, facts);
  }
}

/** Two calendar dates, so no time zone comes into it (ADR-0018). */
function endDateHold(leave: LeaveToSend, employeeEnds: string | null): Hold[] {
  if (employeeEnds === null || leave.endDate <= employeeEnds) return [];
  return [{ reason: "after_end_date", figures: { leaveEnds: leave.endDate, employeeEnds } }];
}

/**
 * This request's leave is in EH already, but no Claim says so: the database was
 * lost, or a Claim was deleted. A declined record counts for the same Round,
 * because someone may have declined it on purpose.
 */
function markerHold(leave: LeaveToSend, records: LeaveRecord[]): Hold[] {
  const found = records.filter((record) => isOwnRecord(leave, record));
  if (found.length === 0) return [];
  return [{ reason: "already_in_eh", figures: { ehRecordIds: found.map(({ id }) => id) } }];
}

function isOwnRecord(leave: LeaveToSend, record: LeaveRecord): boolean {
  const rounds = markedRounds(record.notes, leave.requestId);
  return rounds.includes(leave.round) || (rounds.length > 0 && isLive(record));
}

/** Overlap (ADR-0023), and the day's hours for part-day leave (ADR-0004). */
function sameDayHolds(leave: LeaveToSend, { records, claims, estimates }: Facts): Hold[] {
  const holds: Hold[] = [];
  const claimOf = new Map(claims.map((claim) => [claim.ehRecordId, claim]));
  const sameDates = records.filter(
    (record) =>
      isLive(record) &&
      record.fromDate <= leave.endDate &&
      record.toDate >= leave.startDate &&
      !isOwnRecord(leave, record),
  );
  // The sync's own, by the ID on its Claim. The EH marker proves nothing: anyone can copy one.
  const sentThatDay = sameDates.filter(
    ({ id, fromDate, toDate }) => claimOf.has(id) && fromDate === toDate,
  );
  const overlapping = sameDates.filter((record) => {
    const claim = sentThatDay.includes(record) ? claimOf.get(record.id) : undefined;
    return !claim || timesCross(leave, claim);
  });
  if (overlapping.length > 0)
    holds.push({
      reason: "overlaps",
      figures: {
        records: overlapping.map((record) => ({
          ehRecordId: isAssumed(record) ? null : record.id,
          requestId: claimOf.get(record.id)?.requestId ?? null,
          leaveCategoryId: record.leaveCategoryId,
          fromDate: record.fromDate,
          toDate: record.toDate,
          hours: record.totalHours,
          status: record.status,
        })),
      },
    });

  const dayHours = estimates.get(estimateKey(leave)) ?? null;
  const alreadySent = sum(sentThatDay.map(({ totalHours }) => totalHours));
  const waiting = sum(sentThatDay.filter(isAssumed).map(({ totalHours }) => totalHours));
  if (dayHours === null || hundredths(dayHours) <= 0)
    holds.push({ reason: "no_day_hours", figures: { date: leave.startDate, dayHours } });
  else if (hundredths(leave.hours + alreadySent) > hundredths(dayHours))
    holds.push({
      reason: "over_day_hours",
      figures: {
        requested: leave.hours,
        alreadySent: rounded(alreadySent - waiting),
        waitingToBeSent: rounded(waiting),
        dayHours,
      },
    });
  return holds;
}

function timesCross(leave: LeaveToSend, claim: SentLeave): boolean {
  if (leave.timezone !== claim.timezone) return true; // Not worth guessing.
  return leave.startTime < claim.endTime && claim.startTime < leave.endTime;
}

/**
 * What's left in EH (ADR-0006, ADR-0021). The two subtractions can't take the
 * same hours: the first is the part of each record that no pay run has, the
 * second is the part a draft has.
 */
function balanceHold(leave: LeaveToSend, { balances, records, payRunLeave }: Facts): Hold[] {
  const isThisType = (one: { leaveCategoryId: number }) =>
    one.leaveCategoryId === leave.leaveCategoryId;
  const balance = balances.find(isThisType);
  if (!balance) return [{ reason: "no_balance", figures: { requested: leave.hours } }];
  if (balance.unitType !== "Hours")
    return [{ reason: "balance_not_in_hours", figures: { unit: balance.unitType } }];

  // Neither may add hours to the balance, whatever EH sends.
  const approved = records.filter((one) => isThisType(one) && one.status === "Approved");
  const notInPayRun = (some: LeaveRecord[]) =>
    sum(some.map(({ totalHours, hoursApplied }) => Math.max(0, totalHours - hoursApplied)));
  const approvedNotInPayRun = notInPayRun(approved.filter((one) => !isAssumed(one)));
  const waitingToBeSent = notInPayRun(approved.filter(isAssumed));
  const inDraftPayRuns = sum(payRunLeave.filter(isThisType).map(({ hours }) => Math.max(0, hours)));
  const left = balance.accruedAmount - approvedNotInPayRun - inDraftPayRuns - waitingToBeSent;
  if (hundredths(leave.hours) <= hundredths(left)) return [];
  return [
    {
      reason: "over_balance",
      figures: {
        requested: leave.hours,
        left: rounded(left),
        balance: rounded(balance.accruedAmount),
        approvedNotInPayRun: rounded(approvedNotInPayRun),
        inDraftPayRuns: rounded(inDraftPayRuns),
        waitingToBeSent: rounded(waitingToBeSent),
      },
    },
  ];
}

/** Adds leave that passed, so the next request is checked as if it's in EH. */
function assumeSent(leave: LeaveToSend, employeeId: number, { records, claims }: Facts): void {
  const id = -1 - records.length; // EH's IDs are over 0.
  records.push({
    id,
    employeeId,
    leaveCategoryId: leave.leaveCategoryId,
    fromDate: leave.startDate,
    toDate: leave.endDate,
    totalHours: leave.hours,
    hoursApplied: 0,
    notes: null,
    status: "Approved",
  });
  claims.push({
    requestId: leave.requestId,
    ehEmployeeId: employeeId,
    ehRecordId: id,
    flag: null,
    claimedAt: "",
    startTime: leave.startTime,
    endTime: leave.endTime,
    timezone: leave.timezone,
  });
}

/** Whether `assumeSent` added it: it passed, but it isn't in EH. */
function isAssumed({ id }: LeaveRecord): boolean {
  return id < 0;
}

function isLive({ status }: LeaveRecord): boolean {
  return status !== "Rejected" && status !== "Cancelled";
}

function estimateKey({ leaveCategoryId, startDate, endDate }: LeaveToSend): string {
  return `${leaveCategoryId} ${startDate} ${endDate}`;
}

/** Hours are compared to 0.01, as in the Hours check (ADR-0004). */
function hundredths(hours: number): number {
  return Math.round(hours * 100);
}

function rounded(hours: number): number {
  return hundredths(hours) / 100;
}

function sum(hours: number[]): number {
  return hours.reduce((total, one) => total + one, 0);
}

async function fewAtATime<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const waiting = items.values();
  const worker = async () => {
    for (const item of waiting) await work(item);
  };
  await Promise.all(Array.from({ length: PEOPLE_AT_ONCE }, worker));
}
