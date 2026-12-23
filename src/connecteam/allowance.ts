/**
 * What a call is for. Leave reaches pay, so balance work stops first when a
 * limit is close.
 */
export type Work = "leave" | "balances";

/** Connecteam limits calls by the minute and by the day. */
export type LimitWindow = "minute" | "day";

export type Answer =
  { allowed: true } | { allowed: false; limit: LimitWindow; retryAfterSeconds: number };

/** One of Connecteam's limits, from a response's headers. `resetsAt` is in ms. */
export interface LimitHeader {
  limit: number;
  remaining: number;
  resetsAt: number;
}

export type LimitHeaders = Record<LimitWindow, LimitHeader>;

/** Permission to call Connecteam, shared by every job. `CallAllowance` is the real one. */
export interface Allowance {
  /** Ask before every call. A yes counts the call. */
  take(work: Work): Promise<Answer>;
  /** Pass on the limits a response gave, so calls from outside the sync count too. */
  report(seen: LimitHeaders): Promise<void>;
  /**
   * Connecteam answered 429 to a call sent at `sentAt` (ms). Stops every job
   * until the next minute and returns the seconds until then, or null if the
   * minute the call was sent in is already over.
   */
  tooManyRequests(sentAt: number): Promise<number | null>;
}
