import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkLeaveTypesFile } from "../../scripts/lib/leave-types-file.ts";
import { checkLeaveTypesLive, passMessage } from "../../scripts/lib/leave-types-live.ts";
import { json, run } from "./fake-api.ts";

const FIXTURE = readFileSync("test/fixtures/leave-types.json", "utf8");
const KEYS = "CONNECTEAM_API_KEY=ct-key\nEH_API_KEY=eh-key\nEH_BUSINESS_ID=12345";

const policy = (id: string, more = {}) => ({
  id,
  name: `Policy ${id}`,
  unit: "hours",
  accrualType: "fixed",
  ...more,
});
const policyType = (id: string, name: string, policies: unknown[]) => ({ id, name, policies });
const category = (id: number, name: string, more = {}) => ({
  id,
  name,
  leaveUnitType: "Hours",
  isBalanceUntracked: false,
  ...more,
});

/** Both systems set up so the fixture passes. Made up, in the shapes of the recorded responses. */
const ANNUAL = policyType("type-annual", "Annual Leave", [
  policy("policy-full-time"),
  policy("policy-part-time"),
]);
const PERSONAL = policyType("type-personal", "Sick Leave", [policy("policy-personal")]);
const CATEGORIES = [category(701, "Annual Leave"), category(704, "Personal Leave")];

type Reply = () => Response;
interface Systems {
  connecteam?: Reply;
  eh?: Reply;
  keys?: string;
  file?: string;
}

const connecteamHas = (...policyTypes: unknown[]): Reply => {
  return () => json({ requestId: "r", data: { policyTypes } });
};
const ehHas = (...categories: unknown[]): Reply => {
  return () => json(categories);
};

/** Runs the check, and records which key each system was sent. */
async function check({ connecteam, eh, keys = KEYS, file = FIXTURE }: Systems = {}) {
  const sent: Record<string, Headers> = {};
  const fakeFetch: typeof fetch = async (input, init) => {
    const { hostname } = new URL(String(input));
    sent[hostname] = new Headers(init?.headers);
    return hostname === "api.connecteam.com"
      ? (connecteam ?? connecteamHas(ANNUAL, PERSONAL))()
      : (eh ?? ehHas(...CATEGORIES))();
  };
  const { pairs } = checkLeaveTypesFile(file);
  const { result } = await run(checkLeaveTypesLive(pairs, keys, fakeFetch));
  return { ...result, sent };
}

const ONE = 'Pair 1 ("Annual Leave" → "Annual Leave"): ';
const TWO = 'Pair 2 ("Sick Leave" → "Personal Leave"): ';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("checking the leave type mapping against both systems", () => {
  it("passes when every pair is safe, and sends each system its own key", async () => {
    const { problems, sent } = await check();
    expect(problems).toEqual([]);
    expect(sent["api.connecteam.com"]?.get("x-api-key")).toBe("ct-key");
    expect(sent["api.yourpayroll.com.au"]?.get("authorization")).toBe(`Basic ${btoa("eh-key:")}`);
  });

  it("refuses IDs that neither system has", async () => {
    const { problems } = await check({
      connecteam: connecteamHas(ANNUAL),
      eh: ehHas(category(701, "Annual Leave")),
    });
    expect(problems).toEqual([
      `${TWO}Connecteam has no policy type type-personal. Copy the ID from \`npm run check:leave-types\`.`,
      `${TWO}EH has no leave category 704. Copy the ID from \`npm run check:leave-types\`.`,
    ]);
  });

  it("refuses a name that isn't the one the ID has now", async () => {
    const { problems } = await check({
      connecteam: connecteamHas({ ...ANNUAL, name: "Holiday" }, PERSONAL),
      eh: ehHas(category(701, "Annual Leave"), category(704, "Long Service Leave")),
    });
    expect(problems).toEqual([
      `${ONE}Connecteam calls policy type type-annual "Holiday", but the file says "Annual Leave". Check it's the right one, then correct the name.`,
      `${TWO}EH calls leave category 704 "Long Service Leave", but the file says "Personal Leave". Check it's the right one, then correct the name.`,
    ]);
  });

  it("refuses a policy that isn't in hours", async () => {
    const inDays = { ...PERSONAL, policies: [policy("policy-personal", { unit: "days" })] };
    const { problems } = await check({ connecteam: connecteamHas(ANNUAL, inDays) });
    expect(problems).toEqual([
      `${TWO}policy "Policy policy-personal" is in days. Use a policy type whose policies are all in hours.`,
    ]);
  });

  it.each(["hourly", "unlimited", "something new"])(
    "refuses a policy whose accrual is %s",
    async (accrualType) => {
      const accrues = { ...PERSONAL, policies: [policy("policy-personal", { accrualType })] };
      const { problems } = await check({ connecteam: connecteamHas(ANNUAL, accrues) });
      expect(problems).toEqual([
        `${TWO}policy "Policy policy-personal" has "${accrualType}" accrual. In Connecteam, give it a limit with fixed accrual of 0 hours.`,
      ]);
    },
  );

  it("refuses a policy type when only one of its policies is wrong", async () => {
    const mixed = {
      ...ANNUAL,
      policies: [policy("policy-full-time"), policy("policy-part-time", { accrualType: "hourly" })],
    };
    const { problems } = await check({ connecteam: connecteamHas(mixed, PERSONAL) });
    expect(problems).toEqual([expect.stringContaining('policy "Policy policy-part-time" has')]);
  });

  it("refuses a policy type with no policies", async () => {
    const { problems } = await check({
      connecteam: connecteamHas(ANNUAL, { ...PERSONAL, policies: [] }),
    });
    expect(problems).toEqual([
      `${TWO}the Connecteam policy type has no policies. Add one in Connecteam, or remove the pair.`,
    ]);
  });

  it("refuses a policy nobody has confirmed by hand, and says what to confirm", async () => {
    const added = { ...PERSONAL, policies: [...PERSONAL.policies, policy("policy-new")] };
    const { problems } = await check({ connecteam: connecteamHas(ANNUAL, added) });
    expect(problems).toEqual([
      `${TWO}policy "Policy policy-new" (policy-new) isn't confirmed. The API doesn't show these settings, so check in Connecteam that accrual is 0 hours per cycle and "Limit negative balance" is on at 0 hours. Then add its ID to confirmedPolicyIds.`,
    ]);
  });

  it.each([
    ["Days", "days"],
    ["Weeks", "weeks"],
  ])("refuses an EH leave category in %s", async (leaveUnitType, unit) => {
    const { problems } = await check({
      eh: ehHas(category(701, "Annual Leave"), category(704, "Personal Leave", { leaveUnitType })),
    });
    expect(problems).toEqual([
      `${TWO}the EH leave category is in ${unit}. Only one in hours can be synced: remove the pair and key this leave by hand.`,
    ]);
  });

  it("refuses an EH leave category with an untracked balance", async () => {
    const untracked = category(704, "Personal Leave", { isBalanceUntracked: true });
    const { problems } = await check({ eh: ehHas(category(701, "Annual Leave"), untracked) });
    expect(problems).toEqual([
      `${TWO}EH keeps no balance for this leave category, so its leave would be held forever. Remove the pair and key this leave by hand.`,
    ]);
  });

  it("reports every problem of every pair in one run", async () => {
    const bad = policy("policy-other", { unit: "days", accrualType: "unlimited" });
    const { problems } = await check({
      connecteam: connecteamHas({ ...ANNUAL, policies: [bad] }),
      eh: ehHas(category(701, "Annual Leave", { leaveUnitType: "Days", isBalanceUntracked: true })),
    });
    expect(problems.filter((one) => one.startsWith(ONE))).toHaveLength(5);
    expect(problems.filter((one) => one.startsWith(TWO))).toHaveLength(2);
  });

  it("still checks the good half of a pair whose other ID can't be used", async () => {
    const file = FIXTURE.replace('"type-personal"', '""').replace("704", "999");
    const { problems } = await check({ file });
    expect(problems).toEqual([expect.stringContaining("EH has no leave category 999")]);
  });
});

describe("when a system can't be read, it's never a pass", () => {
  const wrongUnit = ehHas(
    category(701, "Annual Leave"),
    category(704, "Personal Leave", { leaveUnitType: "Days" }),
  );

  it.each([
    ["refuses the key", () => json({ detail: "private" }, 401), "it answered 401"],
    ["is down", () => json({ detail: "private" }, 503), "it answered 503"],
    ["is over its limit", () => json({}, 429), "it answered 429"],
    [
      "can't be reached",
      () => {
        throw new Error("private");
      },
      "it couldn't be reached",
    ],
    [
      "sends something unexpected",
      () => json({ data: { policyTypes: [{ id: "type-annual" }] } }),
      "its answer couldn't be understood",
    ],
  ] as [string, Reply, string][])(
    "Connecteam %s: says so, and still reports EH's problems",
    async (_, connecteam, why) => {
      const { problems } = await check({ connecteam, eh: wrongUnit });
      expect(problems).toEqual([
        `Couldn't read Connecteam's policy types: ${why}. Check CONNECTEAM_API_KEY in .dev.vars, or try again later. No pair was checked against Connecteam.`,
        expect.stringContaining("the EH leave category is in days"),
      ]);
    },
  );

  it("EH fails: says so, and still reports Connecteam's problems", async () => {
    const { problems } = await check({
      connecteam: connecteamHas(ANNUAL),
      eh: () => json("private", 403),
    });
    expect(problems).toEqual([
      "Couldn't read EH's leave categories: it answered 403. Check EH_API_KEY and EH_BUSINESS_ID in .dev.vars, or try again later. No pair was checked against EH.",
      expect.stringContaining("Connecteam has no policy type type-personal"),
    ]);
  });

  it("EH gives the first page and then fails: a part of the list is not a list", async () => {
    const page = Array.from({ length: 100 }, (_, index) => category(index + 650, `C ${index}`));
    const replies = [() => json(page), () => json({}, 404)];
    const { problems } = await check({ eh: () => (replies.shift() as Reply)() });
    expect(problems).toEqual([expect.stringMatching(/^Couldn't read EH's leave categories/)]);
  });

  it("names every missing key and makes no call without it", async () => {
    const { problems, sent } = await check({ keys: "" });
    expect(problems).toEqual([
      expect.stringMatching(/^CONNECTEAM_API_KEY is missing/),
      expect.stringMatching(/^EH_API_KEY is missing/),
      expect.stringMatching(/^EH_BUSINESS_ID is missing/),
    ]);
    expect(sent).toEqual({});
  });
});

it("lists both systems' names and IDs to choose from, without pairing any", async () => {
  const { listing } = await check({
    connecteam: connecteamHas(ANNUAL, policyType("type-empty", "Empty", [])),
    eh: ehHas(
      category(701, "Annual Leave"),
      category(702, "Compassionate Leave", { leaveUnitType: "Days", isBalanceUntracked: true }),
    ),
  });
  expect(listing).toEqual([
    "Connecteam policy types:",
    '  type-annual  "Annual Leave"',
    '    policy policy-full-time  "Policy policy-full-time"  hours, fixed accrual',
    '    policy policy-part-time  "Policy policy-part-time"  hours, fixed accrual',
    '  type-empty  "Empty"',
    "    no policies",
    "EH leave categories:",
    '  701  "Annual Leave"  hours',
    '  702  "Compassionate Leave"  days, no balance kept',
  ]);
});

it("says on a pass what only a person can check", () => {
  const { pairs } = checkLeaveTypesFile(FIXTURE);
  expect(passMessage(pairs).join("\n")).toMatch(
    /accrual is 0 hours per cycle.*"Limit negative balance"/,
  );
});
