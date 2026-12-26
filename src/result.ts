/** Why a call that may work later didn't work now. */
export type RetryReason =
  /** The limit is used up, here or at the other system. */
  | "rate_limited"
  /** Connecteam only: the day's calls are used up until midnight UTC. No call was made. */
  | "daily_limit"
  /** The other system answered 5xx. */
  | "server"
  | "timeout"
  | "network"
  /** The list changed while it was being read, so rows could be missing. */
  | "list_changed";

/**
 * What calls to Connecteam and EH return. Check `outcome`: a failure is never
 * thrown. `detail` can hold the other system's own error text, which could name a
 * person, so keep it out of logs and messages.
 */
export type Result<T> = { outcome: "ok"; data: T } | Failure;

export type Failure =
  | {
      outcome: "retryable";
      reason: RetryReason;
      status: number | null;
      detail: string;
      /** Set when it's known that trying sooner can't work. */
      retryAfterSeconds: number | null;
    }
  | { outcome: "error"; status: number | null; detail: string };

export function retryable(
  reason: RetryReason,
  detail: string,
  more: { status?: number; retryAfterSeconds?: number | null } = {},
): Failure {
  return { outcome: "retryable", reason, status: null, detail, retryAfterSeconds: null, ...more };
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Why a read failed, without `detail`, which can hold the other system's own text. */
export function failureReason(failure: Failure): string {
  if (failure.status === 200) return "its answer couldn't be understood";
  if (failure.status !== null) return `it answered ${failure.status}`;
  return failure.outcome === "retryable" && failure.reason === "timeout"
    ? "it didn't answer in time"
    : "it couldn't be reached";
}
