import type { User } from "./connecteam/types.ts";
import type { Employee } from "./eh/types.ts";
import type { PayrollIdSource } from "./payroll-id-source.ts";

/**
 * What the matching found for one Connecteam user. `matched` says nothing about
 * whether they still work there: check the employee's `endDate` (ADR-0018).
 *
 * `user` and `employee` hold names, and `payrollId` is personal too: keep them
 * out of logs.
 */
export type EmployeeMatch =
  | { outcome: "matched"; user: User; employee: Employee }
  /** Nothing is synced for them, and there's nothing for an admin to fix. */
  | { outcome: "archived"; user: User }
  | UnmatchedEmployee;

/** Nothing is synced for them until an admin fixes the `reason`. */
export type UnmatchedEmployee = { outcome: "unmatched"; user: User } & (
  | { reason: "payroll_id_blank" }
  | { reason: "no_employee"; payrollId: string }
  | { reason: "shared_in_connecteam"; payrollId: string; otherUserIds: number[] }
  | { reason: "shared_in_eh"; payrollId: string; employees: Employee[] }
);

export type MatchResult =
  /** Every user given, by CT User ID. */
  | { outcome: "ok"; people: Map<number, EmployeeMatch> }
  /** The lists or the setting can't be right, so nobody was judged. Not Unmatched employees. */
  | { outcome: "unusable"; reason: UnusableReason };

export type UnusableReason =
  | "no_users"
  | "no_employees"
  /** No active user has a value in the chosen field: deleted, the wrong ID, or never filled in. */
  | "field_not_found"
  | "field_not_text";

/**
 * Pairs Connecteam users with EH employees on Payroll ID alone, never on names
 * or email (ADR-0002). Give it both complete lists, archived users and
 * terminated employees included: part of a list would hide duplicates.
 */
export function matchEmployees(
  users: User[],
  employees: Employee[],
  source: PayrollIdSource,
): MatchResult {
  if (users.length === 0) return { outcome: "unusable", reason: "no_users" };
  if (employees.length === 0) return { outcome: "unusable", reason: "no_employees" };
  const active = users.filter((user) => !user.isArchived);
  const fieldProblem = source.from === "custom-field" && problemWith(source.customFieldId, active);
  if (fieldProblem) return { outcome: "unusable", reason: fieldProblem };

  const usersById = groupByPayrollId(active, (user) => payrollIdOf(user, source));
  const employeesById = groupByPayrollId(employees, (employee) => employee.externalId ?? "");

  const matchOf = (user: User): EmployeeMatch => {
    if (user.isArchived) return { outcome: "archived", user };
    const payrollId = payrollIdOf(user, source);
    if (payrollId === "") return { outcome: "unmatched", user, reason: "payroll_id_blank" };

    const unmatched = { outcome: "unmatched", user, payrollId } as const;
    const others = usersById.get(comparable(payrollId))?.filter((one) => one !== user) ?? [];
    if (others.length > 0) {
      const otherUserIds = others.map((one) => one.userId);
      return { ...unmatched, reason: "shared_in_connecteam", otherUserIds };
    }
    const [employee, ...rest] = employeesById.get(comparable(payrollId)) ?? [];
    if (!employee) return { ...unmatched, reason: "no_employee" };
    if (rest.length > 0)
      return { ...unmatched, reason: "shared_in_eh", employees: [employee, ...rest] };
    return { outcome: "matched", user, employee };
  };
  return { outcome: "ok", people: new Map(users.map((user) => [user.userId, matchOf(user)])) };
}

/**
 * Two IDs are the same when they differ only in capital letters or the spaces
 * around them. Leading zeros count.
 */
function comparable(id: string): string {
  return id.trim().toLowerCase();
}

/** Blank IDs are left out: they match nobody, and two of them aren't a duplicate. */
function groupByPayrollId<T>(items: T[], idOf: (item: T) => string): Map<string, T[]> {
  const groups = Map.groupBy(items, (item) => comparable(idOf(item)));
  groups.delete("");
  return groups;
}

/** Trimmed. Empty when the chosen field is blank: it never falls back to the CT User ID. */
function payrollIdOf(user: User, source: PayrollIdSource): string {
  if (source.from === "ct-user-id") return String(user.userId);
  const value = fieldOf(user, source.customFieldId)?.value;
  return typeof value === "string" ? value.trim() : "";
}

/** Connecteam leaves a blank field off the profile, so a missing one is a blank one. */
function fieldOf(user: User, customFieldId: number) {
  return user.customFields.find((field) => field.customFieldId === customFieldId);
}

function problemWith(customFieldId: number, active: User[]): UnusableReason | null {
  const fields = active.flatMap((user) => fieldOf(user, customFieldId) ?? []);
  if (
    fields.some(({ type, value }) => type !== "str" || (value != null && typeof value !== "string"))
  )
    return "field_not_text";
  const isFilledIn = fields.some(({ value }) => typeof value === "string" && value.trim() !== "");
  return active.length > 0 && !isFilledIn ? "field_not_found" : null;
}
