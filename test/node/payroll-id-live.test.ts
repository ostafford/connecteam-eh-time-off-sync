import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkPayrollIdLive } from "../../scripts/lib/payroll-id-live.ts";
import { fakeApi, json, run } from "./fake-api.ts";
import { recorded } from "./fake-connecteam.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const fields = () => json(recorded("custom-fields"));

/** Runs the check with this setting, or with the lines of .dev.vars given. */
async function check(source: string, reply: () => Response = fields, key = "ct-key") {
  const connecteam = fakeApi(reply(), reply(), reply());
  const devVars = `CONNECTEAM_API_KEY=${key}\nPAYROLL_ID_SOURCE=${source}`;
  const { result } = await run(checkPayrollIdLive(devVars, connecteam.fetch));
  return { ...result, sent: connecteam.sent };
}

describe("checking the Payroll ID setting against Connecteam", () => {
  it("passes a text field, and names it so a wrong ID shows up", async () => {
    const { problems, pass, sent } = await check("custom-field:99001");
    expect(problems).toEqual([]);
    expect(pass).toEqual([
      expect.stringMatching(/^✓ Payroll ID: Connecteam field 99001 \("Example field 1"\)/),
      expect.stringMatching(/^! .*blank.*Unmatched employee/),
    ]);
    expect(sent[0]?.headers.get("x-api-key")).toBe("ct-key");
  });

  it("passes the CT User ID", async () => {
    const { problems, pass } = await check("ct-user-id");
    expect(problems).toEqual([]);
    expect(pass).toEqual(["✓ Payroll ID: each person's CT User ID"]);
  });

  it("refuses a field Connecteam doesn't have", async () => {
    const { problems } = await check("custom-field:12345");
    expect(problems).toEqual([
      "PAYROLL_ID_SOURCE: Connecteam has no custom field 12345. Copy the ID from `npm run check:payroll-id`.",
    ]);
  });

  it.each([
    [99002, "Example field 2", "date"],
    [99005, "Example field 5", "dropdown"],
  ])("refuses field %i, which isn't text", async (id, name, type) => {
    const { problems } = await check(`custom-field:${id}`);
    expect(problems).toEqual([
      `PAYROLL_ID_SOURCE: Connecteam field ${id} ("${name}") is a ${type} field. Only a text field can hold a Payroll ID.`,
    ]);
  });

  it("lists the text fields to choose from, even before anything is chosen", async () => {
    const { problems, listing } = await check("");
    expect(problems).toEqual([expect.stringMatching(/^PAYROLL_ID_SOURCE is missing/)]);
    expect(listing).toEqual(["Connecteam text fields:", '  99001  "Example field 1"']);
  });

  it("says so when Connecteam has no text field", async () => {
    const { listing } = await check("ct-user-id", () => json({ data: { customFields: [] } }));
    expect(listing).toEqual(["Connecteam text fields:", "  none"]);
  });

  it("is never a pass when Connecteam can't be read, and doesn't repeat its error text", async () => {
    const { problems } = await check("custom-field:99001", () => json({ detail: "private" }, 401));
    expect(problems).toEqual([
      "Couldn't read Connecteam's custom fields: it answered 401. Check CONNECTEAM_API_KEY in .dev.vars, or try again later. PAYROLL_ID_SOURCE wasn't checked against Connecteam.",
    ]);
  });

  it("makes no call without a key", async () => {
    const { problems, sent } = await check("ct-user-id", fields, "");
    expect(problems).toEqual([expect.stringMatching(/^CONNECTEAM_API_KEY is missing/)]);
    expect(sent).toEqual([]);
  });
});
