/**
 * Migrates the live database and deploys the Worker with its API keys. Only
 * `npm run deploy` runs this, after scripts/deploy-config.ts has checked
 * everything and written the built config.
 */
import { readFileSync } from "node:fs";
import { deploy, run } from "./lib/deploy.ts";
import { BUILT_CONFIG, buildDeployConfig } from "./lib/deploy-config.ts";

const built = buildDeployConfig(
  readFileSync("wrangler.jsonc", "utf8"),
  readFileSync(".dev.vars", "utf8"),
);
if (!built.ok) throw new Error(built.problems.join("\n"));
const isDeployed = deploy(built.secrets, BUILT_CONFIG, ({ args, input }) =>
  run(["npx", "--no-install", "wrangler", ...args], input),
);
if (!isDeployed) {
  console.error("✗ The deploy stopped at the step above.");
  process.exit(1);
}
