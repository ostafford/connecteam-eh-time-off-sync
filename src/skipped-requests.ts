import type { RequestProblem } from "./leave-check.ts";

/** Why an approved request wasn't sent. */
export type SkipReason =
  | RequestProblem
  /** An archived Connecteam user (ADR-0018). */
  | "archived"
  /** Connecteam's list of users doesn't have them. */
  | "user_not_found"
  /** An Unmatched employee, and why. */
  | "payroll_id_blank"
  | "no_employee"
  | "shared_in_connecteam"
  | "shared_in_eh";

export interface SkippedRequest {
  requestId: string;
  connecteamUserId: number;
  reason: SkipReason;
}

/**
 * Saves what one poll found: the skipped requests with their current reasons,
 * and nothing for the other requests it saw. A request it didn't see keeps its
 * row. `since` only moves when the reason changes, so an alert can go out once
 * per request and reason (#7).
 */
export async function saveSkipped(
  db: D1Database,
  seen: string[],
  skipped: SkippedRequest[],
): Promise<void> {
  const stillSkipped = new Set(skipped.map(({ requestId }) => requestId));
  const cleared = seen.filter((requestId) => !stillSkipped.has(requestId));
  await db.batch([
    db
      .prepare(
        `INSERT INTO skipped_requests (request_id, connecteam_user_id, reason, since)
         SELECT value ->> 'requestId', value ->> 'connecteamUserId', value ->> 'reason', ?
         FROM json_each(?) WHERE true
         ON CONFLICT (request_id) DO UPDATE SET reason = excluded.reason, since = excluded.since
         WHERE reason <> excluded.reason`,
      )
      .bind(new Date(Date.now()).toISOString(), JSON.stringify(skipped)),
    db
      .prepare("DELETE FROM skipped_requests WHERE request_id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify(cleared)),
  ]);
}
