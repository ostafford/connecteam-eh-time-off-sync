import { describe, expect, it } from "vitest";
import { payrollIdSource, readPayrollIdSource } from "../../src/payroll-id-source.ts";

describe("reading PAYROLL_ID_SOURCE", () => {
  it("is the CT User ID, or one Connecteam field", () => {
    expect(readPayrollIdSource("ct-user-id")).toEqual({ from: "ct-user-id" });
    expect(readPayrollIdSource("custom-field:99001")).toEqual({
      from: "custom-field",
      customFieldId: 99001,
    });
  });

  it.each([
    "",
    " ",
    "99001",
    "userId",
    "CT-USER-ID",
    "custom-field",
    "custom-field:",
    "custom-field:0",
    "custom-field:099001",
    "custom-field:Payroll number",
    "custom-field:99001,99002",
    "custom-field:99999999999999999999",
  ])("refuses %j, and never takes it as the CT User ID", (value) => {
    expect(readPayrollIdSource(value)).toBeNull();
    expect(() => payrollIdSource(value)).toThrow(/^PAYROLL_ID_SOURCE must be /);
  });
});
