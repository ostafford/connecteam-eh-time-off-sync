/** Turns EH's JSON into our types. Each function throws on a shape it doesn't expect. */
import {
  boolean,
  type Fields,
  list,
  number,
  object,
  oneOf,
  orNull,
  string,
  unexpected,
} from "../read-fields.ts";
import type {
  Employee,
  LeaveBalance,
  LeaveCategory,
  LeaveEstimate,
  LeaveRecord,
  PayRun,
  PayRunLeave,
} from "./types.ts";

const UNITS = ["Hours", "Days", "Weeks"] as const;

/** The fields to ask EH for, so the rest of an employee's record is never sent to us. */
export const EMPLOYEE_FIELDS = "Id,ExternalId,FirstName,Surname,Status,EndDate";

export function readEmployee(value: unknown): Employee {
  const from = object(value, "employee");
  return {
    id: number(from, "id"),
    externalId: orNull(from, "externalId", string),
    firstName: orNull(from, "firstName", string),
    surname: orNull(from, "surname", string),
    status: oneOf(from, "status", ["Active", "Terminated", "Incomplete"]),
    endDate: orNull(from, "endDate", date),
  };
}

export function readLeaveCategory(value: unknown): LeaveCategory {
  const from = object(value, "leaveCategory");
  return {
    id: number(from, "id"),
    name: string(from, "name"),
    leaveUnitType: oneOf(from, "leaveUnitType", UNITS),
    isBalanceUntracked: boolean(from, "isBalanceUntracked"),
  };
}

export function readLeaveBalance(value: unknown): LeaveBalance {
  const from = object(value, "leaveBalance");
  return {
    leaveCategoryId: number(from, "leaveCategoryId"),
    accruedAmount: number(from, "accruedAmount"),
    unitType: oneOf(from, "unitType", UNITS),
  };
}

export function readLeaveRecord(value: unknown): LeaveRecord {
  const from = object(value, "leaveRecord");
  return {
    id: number(from, "id"),
    employeeId: number(from, "employeeId"),
    leaveCategoryId: number(from, "leaveCategoryId"),
    fromDate: date(from, "fromDate"),
    toDate: date(from, "toDate"),
    totalHours: number(from, "totalHours"),
    hoursApplied: number(from, "hoursApplied"),
    notes: orNull(from, "notes", string),
    status: oneOf(from, "status", ["Approved", "Pending", "Rejected", "Cancelled"]),
  };
}

export function readEstimate(value: unknown): LeaveEstimate {
  const estimate = object(value, "estimate");
  if (estimate.leaveRequired == null) return { hours: null, details: [] };
  const from = object(estimate.leaveRequired, "leaveRequired");
  return {
    hours: orNull(from, "hours", number),
    details: (orNull(from, "details", list) ?? []).map((line) =>
      string({ details: line }, "details"),
    ),
  };
}

export function readPayRun(value: unknown): PayRun {
  const from = object(value, "payRun");
  return {
    id: number(from, "id"),
    periodStarting: date(from, "payPeriodStarting"),
    periodEnding: date(from, "payPeriodEnding"),
    isFinalised: boolean(from, "isFinalised"),
  };
}

/**
 * Leaves out accruals and adjustments. `LeaveRequest` lines come from an EH leave
 * record; `LeaveTaken` ones were typed into the pay run (ADR-0006).
 */
const TAKEN = ["LeaveRequest", "LeaveTaken"];

export function readPayRunLeave(value: unknown, payRunId: number): PayRunLeave[] {
  const byEmployee = object(object(value, "payRunLeave").leave, "leave");
  return Object.keys(byEmployee).flatMap((employeeId) =>
    list(byEmployee, employeeId)
      .map((line) => object(line, "leaveLine"))
      .filter((line) => TAKEN.includes(string(line, "accrualType")))
      .map((line) => ({
        payRunId,
        employeeId: id(employeeId, "employeeId"),
        leaveCategoryId: id(line.leaveCategoryId, "leaveCategoryId"),
        hours: -number(line, "amount"), // Leave taken is negative in EH.
      })),
  );
}

/** EH sends dates as `2027-01-18T00:00:00`, with no time zone. */
function date(from: Fields, name: string): string {
  const found = /^\d{4}-\d\d-\d\d(?=T|$)/.exec(string(from, name));
  if (!found) throw unexpected(name);
  return found[0];
}

/** Pay run leave gives its IDs as text. */
function id(value: unknown, name: string): number {
  const found = Number(value);
  if (!Number.isInteger(found) || found <= 0) throw unexpected(name);
  return found;
}
