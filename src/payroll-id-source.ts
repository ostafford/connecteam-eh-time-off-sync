/**
 * Reads the client's choice of Payroll ID (ADR-0002). The Worker and the deploy
 * check both read it here, so they can't disagree on what a good one is.
 */

export type PayrollIdSource =
  | { from: "ct-user-id" }
  /** A Connecteam text field that holds the External IDs EH already has. */
  | { from: "custom-field"; customFieldId: number };

/** Completes "PAYROLL_ID_SOURCE must be ...". */
export const PAYROLL_ID_SOURCE_MUST_BE =
  "ct-user-id, or custom-field:<ID> with a text field's ID from `npm run check:payroll-id`";

/** Null when it's missing or invalid. That never means the CT User ID. */
export function readPayrollIdSource(setting: string): PayrollIdSource | null {
  if (setting === "ct-user-id") return { from: "ct-user-id" };
  const customFieldId = Number(/^custom-field:([1-9]\d*)$/.exec(setting)?.[1]);
  return Number.isSafeInteger(customFieldId) ? { from: "custom-field", customFieldId } : null;
}

/** For the Worker. Throws on a setting the deploy script would refuse, a blank one included. */
export function payrollIdSource(setting: string): PayrollIdSource {
  const source = readPayrollIdSource(setting);
  if (!source) throw new Error(`PAYROLL_ID_SOURCE must be ${PAYROLL_ID_SOURCE_MUST_BE}`);
  return source;
}
