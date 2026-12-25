import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildDeployConfig } from "../../scripts/lib/deploy-config.ts";

const template = readFileSync("wrangler.jsonc", "utf8");
const DATABASE_ID = "3f2b8c1e-7a4d-4e9b-9c55-0d1e2f3a4b5c"; // made up

function devVars(values: Record<string, string> = {}): string {
  return Object.entries({
    D1_DATABASE_ID: DATABASE_ID,
    EH_BUSINESS_ID: "12345",
    PAYROLL_ID_SOURCE: "ct-user-id",
    SEND_LEAVE: "off",
    CONNECTEAM_API_KEY: "made-up-ct-key",
    EH_API_KEY: "made-up-eh-key",
    ...values,
  })
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

function problems(devVarsText: string, templateText = template): string[] {
  const built = buildDeployConfig(templateText, devVarsText);
  return built.ok ? [] : built.problems;
}

describe("building the deploy config", () => {
  it("fills the template with this deployment's values and keeps the rest", () => {
    const built = buildDeployConfig(template, devVars());
    expect(built).toMatchObject({
      ok: true,
      databaseId: DATABASE_ID,
      config: {
        name: "connecteam-eh-time-off-sync",
        vars: { EH_BUSINESS_ID: "12345", PAYROLL_ID_SOURCE: "ct-user-id", SEND_LEAVE: "off" },
        d1_databases: [{ binding: "DB", database_id: DATABASE_ID }],
        triggers: { crons: ["*/5 * * * *", "7 17 * * *"] },
      },
    });
  });

  it("reads quoted values and comments as wrangler does", () => {
    const text = `# mine\nD1_DATABASE_ID="${DATABASE_ID}"\nEH_BUSINESS_ID='12345' # the business\nPAYROLL_ID_SOURCE="custom-field:99001"\nSEND_LEAVE=only:6b29f3,6b29f4\nCONNECTEAM_API_KEY=a\nEH_API_KEY=b`;
    expect(problems(text)).toEqual([]);
  });

  it("names every missing value at once", () => {
    const found = problems("");
    expect(found).toHaveLength(6);
    expect(found[0]).toMatch(/D1_DATABASE_ID is missing/);
    expect(found[1]).toMatch(/EH_BUSINESS_ID is missing/);
    expect(found[2]).toMatch(/PAYROLL_ID_SOURCE is missing/);
    expect(found[3]).toMatch(/SEND_LEAVE is missing/);
    expect(found[4]).toMatch(/CONNECTEAM_API_KEY is missing/);
    expect(found[5]).toMatch(/EH_API_KEY is missing/);
  });

  it("refuses the example file as it comes", () => {
    expect(problems(readFileSync(".dev.vars.example", "utf8"))).toHaveLength(6);
  });

  it.each([
    ["the template's placeholder", "set-D1_DATABASE_ID-in-.dev.vars"],
    ["the all-zero id", "00000000-0000-0000-0000-000000000000"],
    ["a database name", "connecteam-eh-time-off-sync"],
    ["a cut-off id", "3f2b8c1e-7a4d-4e9b-9c55"],
  ])("refuses %s as the database id", (_, value) => {
    expect(problems(devVars({ D1_DATABASE_ID: value }))).toEqual([
      expect.stringMatching(/^D1_DATABASE_ID /),
    ]);
  });

  it.each(["0", "-5", "12.5", "your-business-id", "<business id>", "   "])(
    "refuses %j as the EH business ID",
    (value) => {
      expect(problems(devVars({ EH_BUSINESS_ID: `"${value}"` }))).toEqual([
        expect.stringMatching(/^EH_BUSINESS_ID /),
      ]);
    },
  );

  it.each(["99001", "userId", "custom-field:Payroll number"])(
    "refuses %j as the Payroll ID's source",
    (value) => {
      expect(problems(devVars({ PAYROLL_ID_SOURCE: value }))).toEqual([
        expect.stringMatching(/^PAYROLL_ID_SOURCE must be /),
      ]);
    },
  );

  it.each(["on", "all", "only:", "only:*"])("refuses %j as what to send", (value) => {
    expect(problems(devVars({ SEND_LEAVE: value }))).toEqual([
      expect.stringMatching(/^SEND_LEAVE must be /),
    ]);
  });

  it("keeps the API keys out of the config and the settings, and gives them separately", () => {
    const built = buildDeployConfig(template, devVars());
    if (!built.ok) throw new Error("not built");
    const { secrets, ...rest } = built;
    expect(secrets).toEqual({
      CONNECTEAM_API_KEY: "made-up-ct-key",
      EH_API_KEY: "made-up-eh-key",
    });
    expect(JSON.stringify(rest)).not.toContain("made-up");
  });

  it("refuses a template setting it has no check for, so none is deployed blank", () => {
    const withNewVar = template.replace('"EH_BUSINESS_ID": ""', '"EH_BUSINESS_ID": "", "NEW": ""');
    expect(problems(devVars(), withNewVar)).toEqual([expect.stringMatching(/^NEW /)]);
  });

  it("refuses a template that isn't valid or has no DB database", () => {
    expect(problems(devVars(), "{ nope")).toEqual([expect.stringMatching(/wrangler\.jsonc/)]);
    expect(problems(devVars(), template.replace('"DB"', '"OTHER"'))).toEqual([
      expect.stringMatching(/wrangler\.jsonc.*DB/),
    ]);
  });
});
