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

/** A custom field as the account defines it. */
export interface CustomFieldDefinition {
  id: number;
  name: string;
  /** `str` is plain text. Others seen: `date`, `birthday`, `dropdown`, `directManager`, `location`. */
  type: string;
}

/** One person's answer. Connecteam leaves a blank field off their profile. */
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
