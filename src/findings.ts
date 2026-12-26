import { D1_MS } from "./claims.ts";
import { withTimeout } from "./http.ts";
import type { Figures, HoursProblem, NotSynced } from "./leave-check.ts";

/** Why an approved request isn't leave the sync sends. */
export type SkipReason =
  | NotSynced
  /** An archived Connecteam user (ADR-0018). */
  | "archived"
  /** Connecteam's list of users doesn't have them. */
  | "user_not_found"
  /** An Unmatched employee, and why. */
  | "payroll_id_blank"
  | "no_employee"
  | "shared_in_connecteam"
  | "shared_in_eh";

/** Why leave the sync would send is held instead, until a person fixes the cause (ADR-0028). */
export type HoldReason =
  /** Its Hours check can't pass. */
  | HoursProblem
  /** It's dated after the employee's end date (ADR-0018). */
  | "after_end_date"
  /** An EH leave record has its EH marker, but it has no Claim. */
  | "already_in_eh"
  /** Whether other leave for the employee reached EH is still unknown. */
  | "earlier_leave_unclear"
  /** Other leave in EH on the same dates, or at the same times (ADR-0023). */
  | "overlaps"
  /** EH expects no work that day, such as a public holiday (ADR-0004). */
  | "no_day_hours"
  /** More part-day leave than EH's hours for that day (ADR-0004). */
  | "over_day_hours"
  /** EH has no balance for the leave type (ADR-0021). */
  | "no_balance"
  | "balance_not_in_hours"
  /** More than the EH balance has left (ADR-0021). */
  | "over_balance";

export interface Hold {
  reason: HoldReason;
  /** No names, and nothing to put in a log. */
  figures: Figures;
}

export interface SkippedRequest {
  requestId: string;
  connecteamUserId: number;
  reason: SkipReason;
}

export interface HeldRequest {
  requestId: string;
  round: number;
  connecteamUserId: number;
  holds: Hold[];
}

/** What one run found out. A request in none of the lists but `seen` has nothing wrong with it. */
export interface Findings {
  /** Every request looked at. One that isn't here keeps its rows. */
  seen: string[];
  skipped: SkippedRequest[];
  held: HeldRequest[];
  /** Seen, but it couldn't be checked, so any hold it has stays. */
  notJudged: string[];
  /** When the run began reading. An older run never changes a hold that a newer one saved. */
  readAt: string;
}

/**
 * Saves what a run found, all at once, so a request is never both skipped and
 * held. `since` only moves when a reason is new or comes back, so an alert can go
 * out once for each request, reason and `since` (#7). Throws when D1 fails or is
 * slow.
 */
export async function saveFindings(db: D1Database, findings: Findings): Promise<void> {
  const { seen, skipped, held, notJudged, readAt } = findings;
  const holds = JSON.stringify(
    held.flatMap(({ holds, ...request }) =>
      holds.map(({ reason, figures }) => ({ ...request, reason, figures })),
    ),
  );
  const without = (left: string[]) => {
    const out = new Set(left);
    return JSON.stringify(seen.filter((requestId) => !out.has(requestId)));
  };
  const statements = [
    db
      .prepare(
        `INSERT INTO skipped_requests (request_id, connecteam_user_id, reason, since)
         SELECT value ->> 'requestId', value ->> 'connecteamUserId', value ->> 'reason', ?
         FROM json_each(?) WHERE true
         ON CONFLICT (request_id) DO UPDATE SET reason = excluded.reason, since = excluded.since
         WHERE reason <> excluded.reason`,
      )
      .bind(readAt, JSON.stringify(skipped)),
    db
      .prepare("DELETE FROM skipped_requests WHERE request_id IN (SELECT value FROM json_each(?))")
      .bind(without(skipped.map(({ requestId }) => requestId))),
    db
      .prepare(
        // Not once it has a Claim: a slow poll mustn't hold what a job has just sent.
        `INSERT INTO held_leave
           (request_id, round, reason, connecteam_user_id, figures, since, checked_at)
         SELECT value ->> 'requestId', value ->> 'round', value ->> 'reason',
           value ->> 'connecteamUserId', value -> 'figures', ?1, ?1
         FROM json_each(?2)
         WHERE NOT EXISTS (
           SELECT 1 FROM claims
           WHERE request_id = value ->> 'requestId' AND round = value ->> 'round'
         )
         ON CONFLICT (request_id, round, reason) DO UPDATE SET
           figures = excluded.figures,
           since = CASE WHEN cleared_at IS NULL THEN since ELSE excluded.since END,
           checked_at = excluded.checked_at,
           cleared_at = NULL
         WHERE excluded.checked_at >= checked_at`,
      )
      .bind(readAt, holds),
    db
      .prepare(
        `UPDATE held_leave SET cleared_at = ?1, checked_at = ?1
         WHERE cleared_at IS NULL AND checked_at <= ?1
           AND request_id IN (SELECT value FROM json_each(?2))
           AND NOT EXISTS (
             SELECT 1 FROM json_each(?3)
             WHERE value ->> 'requestId' = request_id AND value ->> 'round' = round
               AND value ->> 'reason' = reason
           )`,
      )
      .bind(readAt, without(notJudged), holds),
  ];
  // A job that never settles blocks its employee's line.
  await withTimeout(D1_MS, () => db.batch(statements));
}
