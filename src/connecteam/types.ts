/**
 * The parts of Connecteam's responses the sync uses. Phone numbers, emails and
 * request notes are left out on purpose: nothing here needs them.
 */

export interface User {
  userId: number;
  firstName: string;
  lastName: string;
  isArchived: boolean;
  customFields: CustomField[];
}

export interface CustomField {
  customFieldId: number;
  name: string;
  type: string;
  /** Its shape depends on `type`: text, a number, or a list for a dropdown. */
  value: unknown;
}

export interface PolicyType {
  id: string;
  name: string;
  policies: Policy[];
}

export interface Policy {
  id: string;
  name: string;
  /** `hours` or `days`. */
  unit: string;
  /** `fixed`, `hourly` or `unlimited`. */
  accrualType: string;
}

/** One person's balance in Connecteam: for a mapped policy type, their Mirrored balance. */
export interface Balance {
  userId: number;
  policyId: string;
  /** `hours` or `days`. */
  units: string;
  balance: number;
}

export type LeaveRequestStatus = "approved" | "pending" | "denied";

export interface LeaveRequest {
  id: string;
  userId: number;
  /** May name a policy type that has since been deleted: its requests stay (demo test C1). */
  policyTypeId: string;
  status: LeaveRequestStatus;
  isAllDay: boolean;
  /** `YYYY-MM-DD`, inclusive. */
  startDate: string;
  endDate: string;
  /** `HH:MM:SS`, in `timezone`. */
  startTime: string | null;
  endTime: string | null;
  timezone: string | null;
  /** What Connecteam deducted from the balance. Null unless approved. */
  duration: { units: string; amount: number } | null;
  /** Unix seconds. */
  createdAt: number;
  /** The manager who approved or denied it. */
  replyingManagerId: number | null;
}

/** Why a call that may work later didn't work now. */
export type RetryReason =
  /** The minute limit is used up, here or at Connecteam. */
  | "rate_limited"
  /** The day's calls are used up until midnight UTC. No call was made. */
  | "daily_limit"
  /** Connecteam answered 5xx. */
  | "server"
  | "timeout"
  | "network"
  /** The list changed while its pages were being read, so rows could be missing. */
  | "list_changed";

/**
 * What every call returns. Check `outcome`: a failure is never thrown. `detail`
 * can hold the start of Connecteam's own error text, so keep it out of messages
 * to people.
 */
export type Result<T> =
  | { outcome: "ok"; data: T }
  | {
      outcome: "retryable";
      reason: RetryReason;
      status: number | null;
      detail: string;
      /** Set when it's known that trying sooner can't work. */
      retryAfterSeconds: number | null;
    }
  | { outcome: "error"; status: number | null; detail: string };
