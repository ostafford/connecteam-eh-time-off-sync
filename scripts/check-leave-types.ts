/**
 * Lists both systems' leave types to choose from, then checks this client's
 * Leave type mapping against them (ADR-0003). It only reads, and deploys nothing.
 *
 *   npm run check:leave-types
 *
 * Exits 1 on any problem, including a system it couldn't read.
 */
import { existsSync, readFileSync } from "node:fs";
import { LEAVE_TYPES_FILE } from "../src/leave-types.ts";
import { checkLeaveTypesFile } from "./lib/leave-types-file.ts";
import { checkLeaveTypesLive, passMessage } from "./lib/leave-types-live.ts";

const text = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : undefined);

const { pairs, problems } = checkLeaveTypesFile(text(LEAVE_TYPES_FILE));
const devVars = text(".dev.vars");
if (devVars === undefined) {
  problems.push(".dev.vars not found. Copy .dev.vars.example and fill it in.");
} else {
  const live = await checkLeaveTypesLive(pairs, devVars);
  for (const line of live.listing) console.log(line);
  problems.push(...live.problems);
}

for (const problem of problems) console.error(`✗ ${problem}`);
if (problems.length > 0) process.exit(1);
for (const line of passMessage(pairs)) console.log(line);
