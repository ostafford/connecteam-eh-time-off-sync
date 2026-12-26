import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Claims } from "../../src/claims.ts";
import { ehCallPace } from "../../src/eh/call-pace.ts";
import { EhClient } from "../../src/eh/client.ts";
import type { LeaveToSend } from "../../src/leave-check.ts";
import { checkSafety } from "../../src/leave-safety.ts";
import { ehRecord, fakeSystems, passMinutes } from "./fake-systems.ts";

let systems: Awaited<ReturnType<typeof fakeSystems>>;
let claims: Claims;

beforeEach(async () => {
  systems = await fakeSystems();
  claims = new Claims(env.DB);
});
afterEach(() => {
  vi.restoreAllMocks();
});

function leave(changes: Partial<LeaveToSend> = {}): LeaveToSend {
  return {
    requestId: "request-1",
    round: 1,
    connecteamUserId: 1001,
    policyTypeId: "type-annual",
    leaveCategoryId: 701,
    startDate: "2027-01-20",
    endDate: "2027-01-20",
    startTime: "09:00:00",
    endTime: "12:00:00",
    timezone: "Australia/Melbourne",
    hours: 3,
    ...changes,
  };
}
const afternoon = { startTime: "13:00:00", endTime: "16:00:00" };

const client = () =>
  new EhClient({
    apiKey: "test-key",
    businessId: "12345",
    work: "leave",
    pace: ehCallPace(env),
    attempts: 1,
  });

function checkAll(leaves: LeaveToSend[], endDate: string | null = null) {
  const candidates = leaves.map((one) => ({ leave: one, employee: { id: 501, endDate } }));
  return checkSafety(client(), claims, candidates);
}
const check = async (changes: Partial<LeaveToSend> = {}, endDate: string | null = null) =>
  (await checkAll([leave(changes)], endDate)).get("request-1");

/** Leave the sync has sent for another request, and its record in EH. */
async function sent(
  changes: Partial<LeaveToSend> = {},
  record: Parameters<typeof ehRecord>[0] = {},
) {
  const other = leave({ requestId: "request-0", ...changes });
  const claim = await claims.take(other, 501);
  if (!claim) throw new Error("already claimed");
  const made = ehRecord({ id: 9000, totalHours: other.hours, notes: "CT:request-0#1", ...record });
  systems.records.push(made);
  await claims.saveRecord(claim, made.id, null);
}

const SAFE = { outcome: "safe" };
const held = (reason: string, figures: object = {}) => ({
  outcome: "held",
  holds: [{ reason, figures: expect.objectContaining(figures) }],
});

it("passes leave that fits the balance and the day, with nothing else in EH", async () => {
  expect(await check()).toEqual(SAFE);
});

describe("the end date", () => {
  it.each([
    ["2027-01-19", held("after_end_date", { leaveEnds: "2027-01-20", employeeEnds: "2027-01-19" })],
    ["2027-01-20", SAFE],
    ["2027-01-21", SAFE],
  ])("%s", async (endDate, expected) => {
    expect(await check({}, endDate)).toEqual(expected);
  });
});

describe("the balance", () => {
  const balance = (accruedAmount: number) => {
    systems.balances = [
      { employeeId: 501, leaveCategoryId: 701, accruedAmount, unitType: "Hours" },
    ];
  };

  it.each([
    [3, SAFE],
    [2.996, SAFE],
    [2.99, held("over_balance", { requested: 3, left: 2.99 })],
    [0, held("over_balance", { requested: 3, left: 0 })],
    [-4, held("over_balance", { requested: 3, left: -4 })],
  ])("of %d h, for 3 h", async (hours, expected) => {
    balance(hours);
    expect(await check()).toEqual(expected);
  });

  it("is less approved leave that isn't in a pay run, whoever entered it", async () => {
    balance(10);
    const date = "2027-01-11T00:00:00";
    systems.records = [
      ehRecord({ fromDate: date, toDate: date }),
      ehRecord({ id: 8002, fromDate: date, toDate: date, status: "Rejected" }),
      ehRecord({ id: 8003, fromDate: date, toDate: date, leaveCategoryId: 702 }),
    ];
    expect(await check()).toEqual(held("over_balance", { left: 2.4, approvedNotInPayRun: 7.6 }));
  });

  it("is less leave in a draft pay run, but not a finalised one, or anyone else's", async () => {
    balance(8);
    const line = { employeeId: 501, leaveCategoryId: 701, hours: 7.6 };
    systems.payRuns = [{ id: 801, isFinalised: true, leave: [line] }];
    expect(await check()).toEqual(SAFE);
    systems.payRuns.push({
      id: 802,
      isFinalised: false,
      leave: [line, { ...line, employeeId: 502 }, { ...line, leaveCategoryId: 702 }],
    });
    expect(await check()).toEqual(held("over_balance", { left: 0.4, inDraftPayRuns: 7.6 }));
  });

  it("counts leave that's partly in a draft pay run once", async () => {
    balance(11);
    const date = "2027-01-11T00:00:00";
    systems.records = [ehRecord({ fromDate: date, toDate: date, totalHours: 8, hoursApplied: 3 })];
    systems.payRuns = [
      { id: 802, isFinalised: false, leave: [{ employeeId: 501, leaveCategoryId: 701, hours: 3 }] },
    ];
    expect(await check()).toEqual(SAFE);
    balance(10.99);
    expect(await check()).toEqual(
      held("over_balance", { left: 2.99, approvedNotInPayRun: 5, inDraftPayRuns: 3 }),
    );
  });

  it("holds when EH has none for the leave type, or it isn't in hours", async () => {
    systems.balances = [];
    expect(await check()).toEqual(held("no_balance"));
    systems.balances = [
      { employeeId: 501, leaveCategoryId: 701, accruedAmount: 40, unitType: "Days" },
    ];
    expect(await check()).toEqual(held("balance_not_in_hours", { unit: "Days" }));
  });
});

describe("the hours of the day", () => {
  it("holds 09:00 to 17:00 on a 7.6 h day", async () => {
    expect(await check({ endTime: "17:00:00", hours: 8 })).toEqual(
      held("over_day_hours", { requested: 8, alreadySent: 0, dayHours: 7.6 }),
    );
  });

  it("passes leave of exactly the day's hours", async () => {
    expect(await check({ endTime: "16:36:00", hours: 7.6 })).toEqual(SAFE);
  });

  it.each([0, null])("holds any leave when EH gives %j, as on a public holiday", async (hours) => {
    systems.dayHours = (date) => (date === "2027-01-26" ? hours : 7.6);
    expect(await check({ startDate: "2027-01-26", endDate: "2027-01-26" })).toEqual(
      held("no_day_hours", { dayHours: hours }),
    );
  });

  it("counts part-day leave the sync already sent for the date, at EH's hours", async () => {
    await sent();
    expect(await check({ ...afternoon })).toEqual(SAFE);
    for (const record of systems.records) record.totalHours = 5;
    expect(await check({ ...afternoon })).toEqual(
      held("over_day_hours", { requested: 3, alreadySent: 5, dayHours: 7.6 }),
    );
  });
});

describe("other leave in EH", () => {
  it.each([
    ["a payroll admin entered", {}],
    ["is in another leave category", { leaveCategoryId: 702 }],
    ["is still pending", { status: "Pending" }],
    ["covers several days", { fromDate: "2027-01-18T00:00:00", toDate: "2027-01-22T00:00:00" }],
    ["starts that day", { toDate: "2027-01-22T00:00:00" }],
    ["has another request's marker but no Claim", { notes: "CT:request-0#1" }],
  ])("holds leave on the same date when it %s", async (_, changes) => {
    systems.records = [ehRecord({ totalHours: 1, ...changes })];
    expect(await check()).toEqual(
      held("overlaps", { records: [expect.objectContaining({ ehRecordId: 8001 })] }),
    );
  });

  it.each([
    ["is Rejected", { status: "Rejected" }],
    ["is Cancelled", { status: "Cancelled" }],
    ["ends the day before", { fromDate: "2027-01-18T00:00:00", toDate: "2027-01-19T00:00:00" }],
  ])("doesn't matter when it %s", async (_, changes) => {
    systems.records = [ehRecord({ totalHours: 1, ...changes })];
    expect(await check()).toEqual(SAFE);
  });

  it("may be part-day leave the sync sent, even with its marker gone", async () => {
    await sent({}, { notes: "" });
    expect(await check({ ...afternoon })).toEqual(SAFE);
    expect(await check({ startTime: "12:00:00", endTime: "15:00:00" })).toEqual(SAFE);
  });

  it.each([
    ["their times cross", { startTime: "11:59:00", endTime: "13:59:00", hours: 2 }, {}],
    ["their time zones differ", { ...afternoon, timezone: "Australia/Perth" }, {}],
    ["someone made it longer in EH", afternoon, { toDate: "2027-01-21T00:00:00" }],
  ])("holds leave the sync sent on the same date when %s", async (_, changes, record) => {
    await sent({}, record);
    expect(await check(changes)).toEqual(
      held("overlaps", { records: [expect.objectContaining({ ehRecordId: 9000 })] }),
    );
  });
});

describe("a record with this request's own EH marker, but no Claim", () => {
  it.each(["Approved", "Pending", "Rejected", "Cancelled"])("holds it when %s", async (status) => {
    systems.records = [ehRecord({ notes: "CT:request-1#1", status })];
    expect(await check()).toEqual(held("already_in_eh", { ehRecordIds: [8001] }));
  });

  it("holds it on another date, and lists every one", async () => {
    const date = "2027-01-12T00:00:00";
    const notes = "CT:request-1#1";
    systems.records = [
      ehRecord({ notes, fromDate: date, toDate: date }),
      ehRecord({ notes, id: 8002, status: "Cancelled" }),
    ];
    expect(await check()).toEqual(held("already_in_eh", { ehRecordIds: [8001, 8002] }));
  });

  it("holds it for another Round only while that one is live", async () => {
    systems.records = [ehRecord({ notes: "CT:request-1#2" })];
    expect(await check()).toEqual(held("already_in_eh", { ehRecordIds: [8001] }));
    systems.records = [ehRecord({ notes: "CT:request-1#2", status: "Rejected" })];
    expect(await check()).toEqual(SAFE);
  });
});

describe("an earlier Claim for the same employee", () => {
  const other = leave({ requestId: "request-0", startDate: "2027-01-11", endDate: "2027-01-11" });

  it("makes other leave wait while it's unanswered, and holds it once recovery is overdue", async () => {
    await claims.take(other, 501);
    expect(await check()).toMatchObject({ outcome: "not_judged" });
    passMinutes(16);
    expect(await check()).toEqual(held("earlier_leave_unclear", { requestIds: ["request-0"] }));
  });

  it("does the same while its record isn't in EH's list", async () => {
    await sent({ startDate: "2027-01-11", endDate: "2027-01-11" });
    systems.records = [];
    expect(await check()).toMatchObject({ outcome: "not_judged" });
    passMinutes(16);
    expect(await check()).toEqual(held("earlier_leave_unclear", { requestIds: ["request-0"] }));
  });

  it("doesn't hold other leave once it's flagged, because EH's list has been read since", async () => {
    const claim = await claims.take(other, 501);
    if (claim) await claims.flag(claim, "not_found");
    expect(await check()).toEqual(SAFE);
  });

  it("doesn't matter when it was for someone else", async () => {
    await claims.take(other, 502);
    expect(await check()).toEqual(SAFE);
  });
});

describe("several requests", () => {
  it("are checked in order, as if each that passes is sent", async () => {
    systems.balances = [
      { employeeId: 501, leaveCategoryId: 701, accruedAmount: 8, unitType: "Hours" },
    ];
    const day = (requestId: string, date: string, hours: number) =>
      leave({ requestId, startDate: date, endDate: date, hours });
    const verdicts = await checkAll([
      day("a", "2027-01-20", 5),
      day("b", "2027-01-21", 5),
      day("c", "2027-01-22", 3),
    ]);
    expect(verdicts.get("a")).toEqual(SAFE);
    expect(verdicts.get("b")).toEqual(held("over_balance", { requested: 5, left: 3 }));
    expect(verdicts.get("c")).toEqual(SAFE);
  });

  it("on one date share the day's hours, and can't cross", async () => {
    const verdicts = await checkAll([
      leave({ requestId: "a" }),
      leave({ requestId: "b" }),
      leave({ requestId: "c", ...afternoon, hours: 5 }),
    ]);
    expect(verdicts.get("a")).toEqual(SAFE);
    expect(verdicts.get("b")).toEqual(
      held("overlaps", {
        records: [expect.objectContaining({ requestId: "a", ehRecordId: null })],
      }),
    );
    expect(verdicts.get("c")).toEqual(
      held("over_day_hours", { requested: 5, alreadySent: 0, waitingToBeSent: 3 }),
    );
  });
});

it("gives every reason, not only the first", async () => {
  systems.balances = [];
  systems.dayHours = () => 0;
  systems.records = [ehRecord()];
  const verdict = await check({}, "2027-01-01");
  expect(verdict?.outcome === "held" && verdict.holds.map(({ reason }) => reason)).toEqual([
    "after_end_date",
    "overlaps",
    "no_day_hours",
    "no_balance",
  ]);
});

describe("a read that fails", () => {
  it.each(["leaverequest", "estimate", "payrun", "leavebalances"])(
    "judges nothing: %s",
    async (call) => {
      systems.broken = [`GET ${call}`];
      systems.balances = [];
      expect(await check()).toEqual({ outcome: "not_judged", why: expect.any(String) });
    },
  );

  it("judges nobody when one draft pay run's leave can't be read", async () => {
    systems.payRuns = [{ id: 802, isFinalised: false, leave: [] }];
    systems.broken = ["leaveaccrued"];
    expect(await check()).toMatchObject({ outcome: "not_judged" });
  });

  it("for one person doesn't stop another's check", async () => {
    systems.failFor = (path) => path.includes("/501/");
    const one = { leave: leave(), employee: { id: 501, endDate: null } };
    const two = { leave: leave({ requestId: "b" }), employee: { id: 502, endDate: null } };
    const verdicts = await checkSafety(client(), claims, [one, two]);
    expect(verdicts.get("request-1")).toMatchObject({ outcome: "not_judged" });
    expect(verdicts.get("b")).toEqual(SAFE);
  });
});

it("reads leave records, then pay runs, then the balance, so a change in between holds", async () => {
  await check();
  const order = ["leaverequest", "payrun", "leavebalances"].map((one) =>
    systems.calls.indexOf(`GET ${one}`),
  );
  expect(order.every((at) => at >= 0)).toBe(true);
  expect(order).toEqual(order.toSorted((a, b) => a - b));
});
