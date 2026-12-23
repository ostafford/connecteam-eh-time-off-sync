/**
 * Writes wrangler.built.jsonc, the config every deploy uses, from the
 * wrangler.jsonc template plus .dev.vars.
 *
 *   npm run deploy:config   build it and check the values
 *   npm run deploy          the same, then check the live account, then deploy
 *
 * On any problem it exits 1 and leaves no built config behind to deploy by hand.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { checkLive } from "./lib/check-live.ts";
import { buildDeployConfig } from "./lib/deploy-config.ts";

const BUILT_CONFIG = "wrangler.built.jsonc";

function stop(problems: string[]): never {
  rmSync(BUILT_CONFIG, { force: true });
  for (const problem of problems) console.error(`✗ ${problem}`);
  console.error("Nothing was deployed.");
  process.exit(1);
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

if (!existsSync(".dev.vars")) stop([".dev.vars not found. Copy .dev.vars.example and fill it in."]);
const built = buildDeployConfig(
  readFileSync("wrangler.jsonc", "utf8"),
  readFileSync(".dev.vars", "utf8"),
);
if (!built.ok) stop(built.problems);
writeFileSync(BUILT_CONFIG, `${JSON.stringify(built.config, null, 2)}\n`);
console.log(`✓ ${BUILT_CONFIG} written from .dev.vars`);

if (process.argv.includes("--check-live")) {
  const live = checkLive(built, wrangler);
  if (!live.ok) stop(live.problems);
  for (const note of live.notes) console.log(`! ${note}`);
  console.log("✓ Matches the Cloudflare account");
} else {
  console.log("! Not checked against the live account. `npm run deploy` does that.");
}
