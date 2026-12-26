import { expect, it } from "vitest";
import { type Command, deploy, run as runProgram } from "../../scripts/lib/deploy.ts";

const SECRETS = { CONNECTEAM_API_KEY: 'made-up "key" $1', EH_API_KEY: "made-up-eh-key" };

/** Runs a deploy with a `wrangler` that fails at the step named. */
function run(failsAt?: string) {
  const ran: Command[] = [];
  const isDeployed = deploy(SECRETS, "built.jsonc", (command) => {
    ran.push(command);
    return !(failsAt && command.args.includes(failsAt));
  });
  return { ran, isDeployed };
}

it("migrates the database, then deploys", () => {
  const { ran, isDeployed } = run();
  expect(isDeployed).toBe(true);
  expect(ran.map(({ args }) => args)).toEqual([
    ["d1", "migrations", "apply", "DB", "--remote", "--config", "built.jsonc"],
    ["deploy", "--config", "built.jsonc", "--secrets-file", "/dev/stdin"],
  ]);
});

it("gives the API keys to the deploy through its input only, never on a command line", () => {
  const { ran } = run();
  expect(ran.map(({ input }) => input)).toEqual([undefined, expect.any(String)]);
  expect(JSON.parse(ran[1]?.input ?? "")).toEqual(SECRETS);
  expect(JSON.stringify(ran.map(({ args }) => args))).not.toContain("made-up");
});

it("doesn't deploy when a migration fails", () => {
  const { ran, isDeployed } = run("migrations");
  expect(isDeployed).toBe(false);
  expect(ran).toHaveLength(1);
});

it("a program can read the keys from /dev/stdin, as wrangler does", () => {
  const check = `const { readFileSync } = require("node:fs");
    process.exit(readFileSync("/dev/stdin", "utf8") === process.argv[1] ? 0 : 1)`;
  expect(runProgram(["node", "-e", check, "as sent"], "as sent")).toBe(true);
  expect(runProgram(["node", "-e", check, "as sent"], "something else")).toBe(false);
});

it("says so when the deploy itself fails", () => {
  expect(run("deploy").isDeployed).toBe(false);
});
