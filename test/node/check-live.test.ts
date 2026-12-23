import { describe, expect, it } from "vitest";
import { checkLive } from "../../scripts/lib/check-live.ts";

const OURS = "3f2b8c1e-7a4d-4e9b-9c55-0d1e2f3a4b5c"; // made up, like every id here
const OTHER = "9a8b7c6d-1111-4222-8333-444455556666";
const deploy = { databaseId: OURS, vars: { EH_BUSINESS_ID: "12345" } };

/** Answers as wrangler would for this account. An Error stands for a failed command. */
function account(answers: {
  databases?: { uuid: string }[] | Error;
  deployment?: { versions: { version_id: string; percentage: number }[] } | Error;
  bindings?: Record<string, unknown>[] | Error;
}) {
  const answer = (value: unknown): string => {
    if (value instanceof Error) throw value;
    return JSON.stringify(value);
  };
  return (args: string[]): string => {
    const command = args.slice(0, 2).join(" ");
    if (command === "d1 list") return answer(answers.databases ?? [{ uuid: OURS }]);
    if (command === "deployments status")
      return answer(answers.deployment ?? { versions: [{ version_id: "live", percentage: 100 }] });
    if (command === "versions view" && args[2] === "live") {
      const { bindings } = answers;
      return answer(bindings instanceof Error ? bindings : { resources: { bindings } });
    }
    throw new Error(`unexpected: wrangler ${args.join(" ")}`);
  };
}

const liveBindings = (database_id: string, businessId = "12345") => [
  { type: "d1", name: "DB", database_id },
  { type: "plain_text", name: "EH_BUSINESS_ID", text: businessId },
];

describe("checking against the live account", () => {
  it("allows a deploy that matches the live Worker", () => {
    expect(checkLive(deploy, account({ bindings: liveBindings(OURS) }))).toEqual({
      ok: true,
      notes: [],
    });
  });

  it("reads the live database id under either name wrangler's types give it", () => {
    const live = [{ type: "d1", name: "DB", id: OTHER }];
    const result = checkLive(deploy, account({ bindings: live }));
    expect(result).toEqual({ ok: false, problems: [expect.stringContaining(OTHER)] });
  });

  it("allows a first deploy, when there's no live Worker yet", () => {
    const notFound = new Error("This Worker does not exist on your account. [code: 10007]");
    expect(checkLive(deploy, account({ deployment: notFound }))).toMatchObject({ ok: true });
  });

  it("refuses a database that isn't on the logged-in account", () => {
    expect(checkLive(deploy, account({ databases: [{ uuid: OTHER }] }))).toEqual({
      ok: false,
      problems: [expect.stringContaining("isn't on the Cloudflare account")],
    });
  });

  it("refuses to point the live Worker at a different database", () => {
    const result = checkLive(deploy, account({ bindings: liveBindings(OTHER) }));
    expect(result).toEqual({ ok: false, problems: [expect.stringContaining(OTHER)] });
  });

  it("allows a changed setting, but says so", () => {
    const result = checkLive(deploy, account({ bindings: liveBindings(OURS, "999") }));
    expect(result).toEqual({ ok: true, notes: ['EH_BUSINESS_ID changes from "999" to "12345"'] });
  });

  it.each([
    ["the databases", { databases: new Error("not logged in") }],
    ["the live deployment", { deployment: new Error("network down") }],
    ["the live settings", { bindings: new Error("network down") }],
    ["a live deployment with no version", { deployment: { versions: [] } }],
    ["live settings with no database", { bindings: [] }],
  ])("refuses when it can't read %s", (_, answers) => {
    expect(checkLive(deploy, account(answers))).toMatchObject({ ok: false });
  });

  it("refuses when wrangler's answer isn't the JSON it expects", () => {
    expect(checkLive(deploy, () => "Please log in")).toMatchObject({ ok: false });
  });
});
