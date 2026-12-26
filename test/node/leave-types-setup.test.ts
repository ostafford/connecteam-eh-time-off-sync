import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LEAVE_TYPES_FILE } from "../../src/leave-types.ts";

const EXAMPLE = "clients/_example/leave-types.json";
const FIXTURE = "test/fixtures/leave-types.json";
// Made up.
const DEV_VARS =
  "D1_DATABASE_ID=3f2b8c1e-7a4d-4e9b-9c55-0d1e2f3a4b5c\nEH_BUSINESS_ID=12345\nPAYROLL_ID_SOURCE=ct-user-id\nSEND_LEAVE=off\n";
const API_KEYS = "CONNECTEAM_API_KEY=made-up-key\nEH_API_KEY=made-up-key\n";

/** A folder of its own, so no test reads or changes this clone's mapping. */
let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "leave-types-"));
  cpSync("clients/_example", join(folder, "clients/_example"), { recursive: true });
  cpSync("wrangler.jsonc", join(folder, "wrangler.jsonc"));
});
afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

function node(script: string, ...args: string[]) {
  const run = spawnSync("node", [resolve(script), ...args], { cwd: folder, encoding: "utf8" });
  return { status: run.status, output: run.stdout + run.stderr };
}

function write(file: string, text: string): void {
  mkdirSync(join(folder, "clients/self"), { recursive: true });
  writeFileSync(join(folder, file), text);
}

const mapping = () => readFileSync(join(folder, LEAVE_TYPES_FILE), "utf8");

it("git ignores the client's mapping", () => {
  expect(execFileSync("git", ["check-ignore", LEAVE_TYPES_FILE], { encoding: "utf8" }).trim()).toBe(
    LEAVE_TYPES_FILE,
  );
});

describe("npm install", () => {
  it("runs the step that copies the placeholder in", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
    expect(scripts.postinstall).toBe("node scripts/ensure-leave-types.mjs");
  });

  it("copies the placeholder into a fresh clone", () => {
    expect(node("scripts/ensure-leave-types.mjs").status).toBe(0);
    expect(mapping()).toBe(readFileSync(EXAMPLE, "utf8"));
  });

  it("never touches a mapping that's already there, even an unfinished one", () => {
    write(LEAVE_TYPES_FILE, "{ half done");
    expect(node("scripts/ensure-leave-types.mjs").status).toBe(0);
    expect(mapping()).toBe("{ half done");
  });
});

describe("npm run deploy:config", () => {
  const built = () => existsSync(join(folder, "wrangler.built.jsonc"));

  it("builds the config, and says the mapping hasn't been checked live", () => {
    write(".dev.vars", DEV_VARS + API_KEYS);
    write(LEAVE_TYPES_FILE, readFileSync(FIXTURE, "utf8"));
    const { status, output } = node("scripts/deploy-config.ts");
    expect(output).not.toContain("made-up-key");
    expect(readFileSync(join(folder, "wrangler.built.jsonc"), "utf8")).not.toContain("made-up-key");
    expect(output).toMatch(/Not checked against .*Connecteam or EH/);
    expect(status).toBe(0);
    expect(built()).toBe(true);
  });

  it.each([
    ["missing", null, /leave-types\.json not found/],
    ["not valid", "{ nope", /isn't valid JSON/],
    ["still the placeholder", readFileSync(EXAMPLE, "utf8"), /still has the example's ID/],
  ])("refuses a mapping that's %s, and leaves no config behind", (_, text, expected) => {
    write(".dev.vars", DEV_VARS + API_KEYS);
    write("wrangler.built.jsonc", "{}");
    if (text !== null) write(LEAVE_TYPES_FILE, text);
    const { status, output } = node("scripts/deploy-config.ts");
    expect(output).toMatch(expected);
    expect(status).toBe(1);
    expect(built()).toBe(false);
  });

  it("reports .dev.vars and the mapping together", () => {
    const { status, output } = node("scripts/deploy-config.ts");
    expect(output).toMatch(/\.dev\.vars not found/);
    expect(output).toMatch(/leave-types\.json not found/);
    expect(status).toBe(1);
  });
});

it("npm run deploy refuses before it reaches Cloudflare when the mapping can't be checked live", () => {
  write(".dev.vars", DEV_VARS); // No API keys, so nothing is called.
  write(LEAVE_TYPES_FILE, readFileSync(FIXTURE, "utf8"));
  const { status, output } = node("scripts/deploy-config.ts", "--check-live");
  expect(output).toMatch(/CONNECTEAM_API_KEY is missing/);
  expect(output).toMatch(/EH_API_KEY is missing/);
  expect(output).not.toMatch(/Cloudflare account/);
  expect(status).toBe(1);
  expect(existsSync(join(folder, "wrangler.built.jsonc"))).toBe(false);
});

it("npm run check:leave-types fails when it can't check, and lists every reason", () => {
  const { status, output } = node("scripts/check-leave-types.ts");
  expect(output).toMatch(/\.dev\.vars not found/);
  expect(output).toMatch(/leave-types\.json not found/);
  expect(status).toBe(1);
});

it("npm run check:payroll-id fails when there's no .dev.vars", () => {
  const { status, output } = node("scripts/check-payroll-id.ts");
  expect(output).toMatch(/\.dev\.vars not found/);
  expect(status).toBe(1);
});
