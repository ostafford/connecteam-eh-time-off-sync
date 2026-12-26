import type { Failure } from "../result.ts";

/**
 * The parts of EH's responses the sync uses. EH's employee records also hold tax
 * file numbers, bank details, super and addresses: nothing here needs them, so
 * they're never asked for. All dates are `YYYY-MM-DD`.
 */

export interface Employee {
  id: number;
  /** The Payroll ID. */
  externalId: string | null;
  firstName: string | null;
  surname: string | null;
  /** `Terminated` as soon as an end date is entered, even a future one: compare `endDate` (ADR-0018). */
  status: "Active" | "Terminated" | "Incomplete";
  endDate: string | null;
}

export type LeaveUnit = "Hours" | "Days" | "Weeks";

export interface LeaveCategory {
  id: number;
  name: string;
  leaveUnitType: LeaveUnit;
  isBalanceUntracked: boolean;
}

export interface LeaveBalance {
  leaveCategoryId: number;
  /** In `unitType`. Approved leave stays in it until its pay run is finalised (ADR-0006). */
  accruedAmount: number;
  unitType: LeaveUnit;
}

/** An EH leave record. */
export interface LeaveRecord {
  id: number;
  employeeId: number;
  leaveCategoryId: number;
  fromDate: string;
  toDate: string;
  totalHours: number;
  /** Applied to a pay run, maybe only a draft, so it doesn't mean paid (ADR-0009). */
  hoursApplied: number;
  /** Holds the EH marker on records the sync made. A person may have written anything here. */
  notes: string | null;
  status: "Approved" | "Pending" | "Rejected" | "Cancelled";
}

export interface LeaveEstimate {
  /**
   * Null when EH gives none. For a leave category in days, EH puts days here,
   * not hours (tested), so only use it for a category in hours.
   */
  hours: number | null;
  /** How EH worked it out, a line at a time. */
  details: string[];
}

export interface PayRun {
  id: number;
  periodStarting: string;
  periodEnding: string;
  isFinalised: boolean;
}

/** Leave taken in a pay run, from an EH leave record or typed straight in. */
export interface PayRunLeave {
  payRunId: number;
  employeeId: number;
  leaveCategoryId: number;
  /** Hours taken, as a positive number. */
  hours: number;
}

/**
 * What became of a create. EH can't spot a repeat, so what the caller may do
 * next depends on which of these it is (ADR-0011).
 */
export type CreateResult =
  | { outcome: "created"; record: LeaveRecord }
  /** Nothing is in EH: it refused, or the call was never sent (`status` is null). */
  | { outcome: "not_created"; status: number | null; detail: string }
  /** It may be in EH. Never create it again: look for its EH marker. */
  | { outcome: "unknown"; status: number | null; detail: string };

export type DeclineResult =
  /** The record is `Rejected` or `Cancelled`, by this call or before it. */
  | { outcome: "ok"; record: LeaveRecord }
  /** EH won't decline it, and it's still live: `hoursApplied` over 0 means it's in a pay run. */
  | { outcome: "refused"; record: LeaveRecord; detail: string }
  | Failure;
