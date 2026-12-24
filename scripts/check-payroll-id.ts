/**
 * Lists Connecteam's text fields to choose from, then checks this client's
 * PAYROLL_ID_SOURCE against them (ADR-0002). It only reads, and deploys nothing.
 *
 *   npm run check:payroll-id
 *
 * Exits 1 on any problem, including when it couldn't read Connecteam.
 */
import { existsSync, readFileSync } from "node:fs";
import { checkPayrollIdLive } from "./lib/payroll-id-live.ts";

if (!existsSync(".dev.vars")) {
  console.error("✗ .dev.vars not found. Copy .dev.vars.example and fill it in.");
  process.exit(1);
}
const { listing, problems, pass } = await checkPayrollIdLive(readFileSync(".dev.vars", "utf8"));
for (const line of listing) console.log(line);
for (const problem of problems) console.error(`✗ ${problem}`);
if (problems.length > 0) process.exit(1);
for (const line of pass) console.log(line);
