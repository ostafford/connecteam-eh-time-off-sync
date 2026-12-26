import { withTimeout } from "./http.ts";
import type { LeaveToSend } from "./leave-check.ts";

/** How long D1 has to answer: a job that never settles blocks its employee's line. */
export const D1_MS = 10_000;
/**
 * How old an unanswered Claim must be before recovery judges it. A create ends
 * within 3 minutes of its Claim, so none is still on its way.
 */
export const RECOVER_AFTER_MINUTES = 10;

/** Why a person must look at a Claim. The sync never acts on it again by itself. */
export type ClaimFlag =
  /** EH refused the create. Nothing is in EH. */
  | "refused"
  /** The outcome was unknown, and no EH leave record has the EH marker. */
  | "not_found"
  /** Two or more EH leave records have the EH marker: the leave may be paid twice. */
  | "found_twice"
  /** The only EH leave record with the EH marker already belongs to another Claim. */
  | "record_taken"
  /** The EH leave record exists but isn't approved. */
  | "not_approved";

/** One Claim. `claimedAt` tells it apart from a later one for the same Round, after a release. */
export interface Claim {
  requestId: string;
  round: number;
  ehEmployeeId: number;
  claimedAt: string;
}

/** What the safety checks need to know of a Claim: whose record it is, and when that leave is. */
export interface SentLeave {
  requestId: string;
  ehEmployeeId: number;
  /** Null, with no flag either, while the create's outcome is unknown. */
  ehRecordId: number | null;
  flag: string | null;
  claimedAt: string;
  startTime: string;
  endTime: string;
  timezone: string;
}

/**
 * The Claims in D1: what makes one request and Round go to EH once (ADR-0011).
 * Every method throws when D1 fails or is slow, and the write may still land.
 */
export class Claims {
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  /**
   * Takes the Claim, or returns null when it's already taken. Only the caller
   * that gets one may call EH.
   */
  async take(leave: LeaveToSend, ehEmployeeId: number): Promise<Claim | null> {
    const claimedAt = now();
    const taken = await this.#run(
      `INSERT INTO claims (request_id, round, connecteam_user_id, eh_employee_id, policy_type_id,
         leave_category_id, start_date, end_date, start_time, end_time, timezone, hours, claimed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (request_id, round) DO NOTHING
       RETURNING request_id`,
      leave.requestId,
      leave.round,
      leave.connecteamUserId,
      ehEmployeeId,
      leave.policyTypeId,
      leave.leaveCategoryId,
      leave.startDate,
      leave.endDate,
      leave.startTime,
      leave.endTime,
      leave.timezone,
      leave.hours,
      claimedAt,
    );
    if (taken.length === 0) return null;
    return { requestId: leave.requestId, round: leave.round, ehEmployeeId, claimedAt };
  }

  /** Gives the Claim up, so a later run can start again. Only when the create was never sent. */
  async release(claim: Claim): Promise<void> {
    await this.#run(`DELETE FROM claims ${THIS_OPEN_CLAIM}`, ...key(claim));
  }

  /** Saves the EH leave record it made. */
  async saveRecord(claim: Claim, ehRecordId: number, flag: ClaimFlag | null): Promise<void> {
    await this.#run(
      `UPDATE claims SET eh_record_id = ?, flag = ?, flagged_at = ? ${THIS_OPEN_CLAIM}`,
      ehRecordId,
      flag,
      flag && now(),
      ...key(claim),
    );
  }

  /** `ehStatus` is EH's HTTP status when it refused. */
  async flag(claim: Claim, flag: ClaimFlag, ehStatus: number | null = null): Promise<void> {
    await this.#run(
      `UPDATE claims SET flag = ?, flagged_at = ?, eh_status = ? ${THIS_OPEN_CLAIM}`,
      flag,
      now(),
      ehStatus,
      ...key(claim),
    );
  }

  /** Whether any Claim has this EH leave record. */
  async hasRecord(ehRecordId: number): Promise<boolean> {
    return (await this.#run("SELECT 1 FROM claims WHERE eh_record_id = ?", ehRecordId)).length > 0;
  }

  /** Every Claim, of any age, for leave sent to these EH employees. */
  async sentTo(ehEmployeeIds: number[]): Promise<SentLeave[]> {
    return this.#run<SentLeave>(
      `SELECT request_id AS requestId, eh_employee_id AS ehEmployeeId, eh_record_id AS ehRecordId,
         flag, claimed_at AS claimedAt, start_time AS startTime, end_time AS endTime, timezone
       FROM claims WHERE eh_employee_id IN (SELECT value FROM json_each(?))`,
      JSON.stringify(ehEmployeeIds),
    );
  }

  /** Which of these requests have a Claim, for any Round. */
  async claimedAmong(requestIds: string[]): Promise<Set<string>> {
    const rows = await this.#run<{ request_id: string }>(
      "SELECT DISTINCT request_id FROM claims WHERE request_id IN (SELECT value FROM json_each(?))",
      JSON.stringify(requestIds),
    );
    return new Set(rows.map((row) => row.request_id));
  }

  /** The CT User IDs with an unanswered Claim at least `minutes` old. */
  async usersWithUnanswered(minutes: number): Promise<number[]> {
    const rows = await this.#run<{ connecteam_user_id: number }>(
      `SELECT DISTINCT connecteam_user_id FROM claims WHERE ${UNANSWERED} AND claimed_at <= ?`,
      minutesAgo(minutes),
    );
    return rows.map((row) => row.connecteam_user_id);
  }

  /** One person's unanswered Claims at least `minutes` old. */
  async unanswered(connecteamUserId: number, minutes: number): Promise<Claim[]> {
    const rows = await this.#run<{
      request_id: string;
      round: number;
      eh_employee_id: number;
      claimed_at: string;
    }>(
      `SELECT request_id, round, eh_employee_id, claimed_at FROM claims
       WHERE ${UNANSWERED} AND claimed_at <= ? AND connecteam_user_id = ?`,
      minutesAgo(minutes),
      connecteamUserId,
    );
    return rows.map((row) => ({
      requestId: row.request_id,
      round: row.round,
      ehEmployeeId: row.eh_employee_id,
      claimedAt: row.claimed_at,
    }));
  }

  async #run<Row>(sql: string, ...values: (string | number | null)[]): Promise<Row[]> {
    const statement = this.#db.prepare(sql).bind(...values);
    return (await withTimeout(D1_MS, () => statement.all<Row>())).results;
  }
}

const UNANSWERED = "eh_record_id IS NULL AND flag IS NULL";
/** With `claimed_at`, so a write that lands late can't touch a newer Claim. */
const THIS_OPEN_CLAIM = `WHERE request_id = ? AND round = ? AND claimed_at = ? AND ${UNANSWERED}`;

function key(claim: Claim): [string, number, string] {
  return [claim.requestId, claim.round, claim.claimedAt];
}

function now(): string {
  return new Date(Date.now()).toISOString();
}

function minutesAgo(minutes: number): string {
  return new Date(Date.now() - minutes * 60_000).toISOString();
}
