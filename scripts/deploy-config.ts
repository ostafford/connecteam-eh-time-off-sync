/**
 * Writes wrangler.built.jsonc, the config every deploy uses, from the
 * wrangler.jsonc template plus .dev.vars, and checks this client's
 * Leave type mapping and Payroll ID setting.
 *
 *   npm run deploy:config   build it and check the values and the mapping's file
 *   npm run deploy          the same, then check the mapping against Connecteam
 *                           and EH, the Payroll ID setting against Connecteam,
 *                           then the Cloudflare account, then scripts/deploy.ts
 *                           migrates the database and deploys
 *
 * On any problem it exits 1 and leaves no built config behind to deploy by hand.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { LEAVE_TYPES_FILE } from "../src/leave-types.ts";
import { checkLive } from "./lib/check-live.ts";
import { BUILT_CONFIG, buildDeployConfig } from "./lib/deploy-config.ts";
import { checkLeaveTypesFile } from "./lib/leave-types-file.ts";
import { checkLeaveTypesLive, passMessage } from "./lib/leave-types-live.ts";
import { checkPayrollIdLive } from "./lib/payroll-id-live.ts";

function stop(problems: string[]): never {
  rmSync(BUILT_CONFIG, { force: true });
  // A Set, because the checks below can find the same .dev.vars value missing.
  for (const problem of new Set(problems)) console.error(`✗ ${problem}`);
  console.error("Nothing was deployed.");
  process.exit(1);
}

function text(path: string): string | undefined {
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
}

function wrangler(args: string[]): string {
  const run = spawnSync("npx", ["--no-install", "wrangler", ...args, "--config", BUILT_CONFIG], {
    encoding: "utf8",
  });
  if (run.error) throw run.error;
  if (run.status !== 0) throw new Error(`${run.stdout}\n${run.stderr}`.trim());
  return run.stdout;
}

// Gone before anything can fail, so an old one is never left to deploy by hand.
rmSync(BUILT_CONFIG, { force: true });

const checkingLive = process.argv.includes("--check-live");
const devVars = text(".dev.vars");
const built =
  devVars === undefined
    ? {
        ok: false as const,
        problems: [".dev.vars not found. Copy .dev.vars.example and fill it in."],
      }
    : buildDeployConfig(readFileSync("wrangler.jsonc", "utf8"), devVars);
const mapping = checkLeaveTypesFile(text(LEAVE_TYPES_FILE));
const problems = [...(built.ok ? [] : built.problems), ...mapping.problems];
const passed: string[] = [];
if (checkingLive && devVars !== undefined) {
  problems.push(...(await checkLeaveTypesLive(mapping.pairs, devVars)).problems);
  const payrollId = await checkPayrollIdLive(devVars);
  problems.push(...payrollId.problems);
  passed.push(...passMessage(mapping.pairs), ...payrollId.pass);
}
if (!built.ok || problems.length > 0) stop(problems);
writeFileSync(BUILT_CONFIG, `${JSON.stringify(built.config, null, 2)}\n`);
console.log(`✓ ${BUILT_CONFIG} written from .dev.vars`);

if (checkingLive) {
  for (const line of passed) console.log(line);
  const live = checkLive(built, wrangler);
  if (!live.ok) stop(live.problems);
  for (const note of live.notes) console.log(`! ${note}`);
  console.log("✓ Matches the Cloudflare account");
} else {
  console.log(
    "! Not checked against the live Cloudflare account, Connecteam or EH. `npm run deploy` does that.",
  );
}
