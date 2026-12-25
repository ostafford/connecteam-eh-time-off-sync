import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { payrollIdSource } from "../../src/payroll-id-source.ts";

// The tests run on the tracked template, whose settings are blank.
it("stops a Worker deployed with the template's blank setting", () => {
  expect(() => payrollIdSource(env.PAYROLL_ID_SOURCE)).toThrow(/PAYROLL_ID_SOURCE must be/);
});
