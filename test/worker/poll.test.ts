import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pollLeave } from "../../src/leave-sync.ts";
import {
  claimOf,
  ehRecord,
  employee,
  fakeSystems,
  holdRows,
  onHold,
  passMinutes,
  REQUEST,
  runCreateJob,
  settings,
  user,
} from "./fake-systems.ts";

let systems: Awaited<ReturnType<typeof fakeSystems>>;
let logged: string[];

beforeEach(async () => {
  logged = [];
  for (const level of ["log", "warn", "error"] as const)
    vi.spyOn(console, level).mockImplementation((line) => void logged.push(String(line)));
  systems = await fakeSystems();
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** Runs one poll, and gives the employees it queued and the summary it logged. */
async function poll(sendLeave?: string, changes: Partial<Env> = {}) {
  const queued: number[] = [];
  const batches: number[] = [];
  const CREATE_LEAVE_QUEUE = {
    sendBatch: async (messages: Iterable<MessageSendRequest<{ connecteamUserId: number }>>) => {
      const bodies = [...messages].map(({ body }) => body);
      batches.push(bodies.length);
      queued.push(...bodies.map((body) => body.connecteamUserId));
    },
  } as unknown as Queue;
  logged.length = 0;
  await pollLeave({ ...settings(sendLeave), CREATE_LEAVE_QUEUE, ...changes });
  return { queued, batches, summary: JSON.parse(logged.at(-1) ?? "null") };
}

const skipped = async () =>
  (
    await env.DB.prepare(
      "SELECT request_id, reason FROM skipped_requests ORDER BY request_id",
    ).all()
  ).results.map((row) => [row.request_id, row.reason]);

const another = (id: string, changes: Partial<typeof REQUEST> = {}) => ({
  ...REQUEST,
  id,
  ...changes,
});

describe("the Reconciliation poll", () => {
  it("queues one job per employee, and sends nothing itself", async () => {
    systems.requests = [REQUEST, another("request-2"), another("request-3", { userId: 1002 })];
    const { queued } = await poll("only:request-1,request-2,request-3");
    expect(queued.sort()).toEqual([1001, 1002]);
    expect(systems.creates).toEqual([]);
    expect(await claimOf()).toBeNull();
  });

  it("queues at most 100 jobs in one batch, as Queues allows", async () => {
    const ids = Array.from({ length: 101 }, (_, index) => 2001 + index);
    systems.users = ids.map((id) => user(id));
    systems.employees = ids.map((id) => employee(id, String(id)));
    systems.balances = ids.map((employeeId) => ({
      employeeId,
      leaveCategoryId: 701,
      accruedAmount: 40,
      unitType: "Hours",
    }));
    systems.requests = ids.map((id) => another(`request-${id}`, { userId: id }));
    const names = systems.requests.map((request) => request.id);
    expect((await poll(`only:${names.join(",")}`)).batches).toEqual([100, 1]);
  });

  it("reads no lists of people once every request has a Claim", async () => {
    await runCreateJob();
    systems.calls.length = 0;
    expect((await poll()).queued).toEqual([]);
    expect(systems.calls).toEqual(["GET requests"]);
  });

  it.each(["off", "only:request-9"])(
    "with SEND_LEAVE %j, queues nothing and counts what could be sent",
    async (setting) => {
      systems.requests = [REQUEST, another("request-2", { isAllDay: true })];
      const { queued, summary } = await poll(setting);
      expect(queued).toEqual([]);
      expect(summary).toMatchObject({ canBeSent: 1, switchedOn: 0, skipped: { all_day: 1 } });
    },
  );

  it("queues an employee whose Claim has had no answer for 10 minutes, even when it's off", async () => {
    systems.onCreate = () => new Response("", { status: 502 });
    await runCreateJob();
    expect((await poll("off")).queued).toEqual([]);
    passMinutes(11);
    expect((await poll("off")).queued).toEqual([1001]);
  });

  it("logs no names, user IDs or outside error text", async () => {
    systems.requests = [REQUEST, another("request-2", { userId: 1003 })];
    await poll();
    systems.broken = ["users"];
    await poll().catch((error) => logged.push(String(error)));
    expect(logged.join("\n")).not.toMatch(/Secret|100\d/);
  });
});

describe("skipped requests", () => {
  it("are recorded with the reason, from the request or from the matching", async () => {
    systems.users = [user(1001), user(1002, true), user(1003)];
    systems.requests = [
      another("a", { policyTypeId: "type-other" }),
      another("b", { isAllDay: true }),
      another("c", { startDate: "2027-01-19" }),
      another("d", { userId: 1002 }),
      another("e", { userId: 1003 }),
      another("f", { userId: 1004 }),
      another("g", { status: "pending" }),
    ];
    await poll();
    expect(await skipped()).toEqual([
      ["a", "unmapped"],
      ["b", "all_day"],
      ["c", "more_than_one_date"],
      ["d", "archived"],
      ["e", "no_employee"],
      ["f", "user_not_found"],
    ]);
  });

  it("keep the time a reason was first seen, until the reason changes", async () => {
    const since = () => env.DB.prepare("SELECT since FROM skipped_requests").first("since");
    systems.requests = [another("a", { isAllDay: true })];
    await poll();
    const first = await since();
    passMinutes(5);
    await poll();
    expect(await since()).toBe(first);
    systems.requests = [another("a", { policyTypeId: "type-other" })];
    await poll();
    expect(await skipped()).toEqual([["a", "unmapped"]]);
    expect(await since()).not.toBe(first);
  });

  it("are queued, and cleared, once the cause is fixed", async () => {
    systems.employees = [employee(502, "1002")];
    expect((await poll()).queued).toEqual([]);
    expect(await skipped()).toEqual([["request-1", "no_employee"]]);
    systems.employees = [employee(501, "1001")];
    expect((await poll()).queued).toEqual([1001]);
    expect(await skipped()).toEqual([]);
  });

  it("are cleared when the request is denied, and kept when it's out of the poll's dates", async () => {
    systems.requests = [another("a", { isAllDay: true }), another("b", { isAllDay: true })];
    await poll();
    systems.requests = [another("a", { status: "denied" })];
    await poll();
    expect(await skipped()).toEqual([["b", "all_day"]]);
  });
});

describe("held leave", () => {
  const balance = (accruedAmount: number) => {
    for (const one of systems.balances) one.accruedAmount = accruedAmount;
  };
  const hoursDiffer = { endTime: "13:00:00" };

  it("isn't queued, and is recorded with every reason and its figures", async () => {
    balance(0);
    systems.dayHours = () => 0;
    const { queued, summary } = await poll();
    expect(queued).toEqual([]);
    expect(summary).toMatchObject({
      canBeSent: 0,
      held: 1,
      heldFor: { no_day_hours: 1, over_balance: 1 },
    });
    expect((await holdRows()).map(({ reason, figures }) => [reason, figures])).toEqual([
      ["no_day_hours", { date: "2027-01-20", dayHours: 0 }],
      ["over_balance", expect.objectContaining({ requested: 3.33, left: 0 })],
    ]);
  });

  it("is recorded whether or not it's switched on", async () => {
    balance(0);
    await poll("off");
    expect(await onHold()).toEqual(["request-1 over_balance"]);
  });

  it("includes a failed Hours check, but only for someone the sync covers", async () => {
    systems.users = [user(1001), user(1002, true)];
    systems.requests = [another("a", hoursDiffer), another("b", { ...hoursDiffer, userId: 1002 })];
    await poll();
    expect(await onHold()).toEqual(["a hours_differ"]);
    expect(await skipped()).toEqual([["b", "archived"]]);
  });

  it("is queued by the next poll once its cause is fixed, and only then", async () => {
    balance(0);
    expect((await poll()).queued).toEqual([]);
    expect((await poll()).queued).toEqual([]);
    balance(8);
    expect((await poll()).queued).toEqual([1001]);
    expect(await onHold()).toEqual([]);
  });

  it("is one alert until its reason goes: new figures don't move its time, coming back does", async () => {
    const row = async () => (await holdRows())[0];
    balance(0);
    await poll();
    const first = await row();
    passMinutes(5);
    balance(2);
    await poll();
    expect(await row()).toMatchObject({ since: first?.since, figures: { left: 2 } });
    expect((await row())?.checked_at).not.toBe(first?.checked_at);
    passMinutes(5);
    balance(8);
    await poll("off");
    expect(await row()).toMatchObject({ since: first?.since, cleared_at: expect.any(String) });
    passMinutes(5);
    balance(0);
    await poll();
    expect((await row())?.since).not.toBe(first?.since);
    expect(await onHold()).toEqual(["request-1 over_balance"]);
  });

  it("gets a new reason beside one that stays", async () => {
    balance(0);
    await poll();
    const [first] = await holdRows();
    passMinutes(5);
    systems.records = [ehRecord({ totalHours: 1, status: "Pending" })];
    await poll();
    const rows = await holdRows();
    expect(rows.map(({ reason }) => reason)).toEqual(["over_balance", "overlaps"]);
    expect(rows[0]?.since).toBe(first?.since);
    expect(rows[1]?.since).not.toBe(first?.since);
  });

  it.each(["denied", "pending"])("is cleared when the request becomes %s", async (status) => {
    balance(0);
    await poll();
    systems.requests = [{ ...REQUEST, status, duration: null }];
    await poll();
    expect(await onHold()).toEqual([]);
  });

  it("is checked again on its new details when it's edited", async () => {
    balance(3);
    await poll();
    const duration = { units: "hours", amount: 2 };
    systems.requests = [{ ...REQUEST, endTime: "11:00:00", duration }];
    expect((await poll()).queued).toEqual([1001]);
    systems.requests = [{ ...REQUEST, isAllDay: true }];
    balance(0);
    await poll();
    expect(await onHold()).toEqual([]);
    expect(await skipped()).toEqual([["request-1", "all_day"]]);
  });

  it("stays when the request is out of the poll's dates", async () => {
    balance(0);
    await poll();
    systems.requests = [];
    await poll();
    expect(await onHold()).toEqual(["request-1 over_balance"]);
  });

  it.each(["leaverequest", "estimate", "payrun", "leavebalances"])(
    "neither clears nor changes when %s can't be read",
    async (call) => {
      balance(0);
      await poll();
      const before = await holdRows();
      balance(40);
      systems.broken = [`GET ${call}`];
      const { queued, summary } = await poll();
      expect(queued).toEqual([]);
      expect(summary).toMatchObject({ canBeSent: 0, notJudged: 1 });
      expect(await holdRows()).toEqual(before);
    },
  );

  it("isn't put on leave that a job sent while the poll was reading", async () => {
    balance(3.33);
    systems.before = async (call) => {
      if (call !== "GET payrun") return; // The poll has read the Claims by now.
      systems.before = async () => {};
      await runCreateJob();
      balance(0);
    };
    await poll();
    expect(systems.creates).toHaveLength(1);
    expect(await holdRows()).toEqual([]);
  });

  it("isn't changed by a slow poll that finishes after a newer one", async () => {
    balance(0);
    await poll("off");
    systems.before = async (call) => {
      if (call !== "GET leavebalances") return;
      systems.before = async () => {};
      passMinutes(5);
      balance(8);
      await poll("off");
      balance(0);
    };
    await poll("off");
    expect(await onHold()).toEqual([]);
  });

  it("gives the balance to leave that's switched on first", async () => {
    balance(4);
    systems.requests = [
      REQUEST,
      another("request-2", { startDate: "2027-01-21", endDate: "2027-01-21" }),
    ];
    expect((await poll("only:request-2")).queued).toEqual([1001]);
    expect(await onHold()).toEqual(["request-1 over_balance"]);
  });

  it("is checked for 200 people a poll, and everyone within a few", async () => {
    const ids = Array.from({ length: 450 }, (_, index) => 2001 + index);
    systems.users = ids.map((id) => user(id));
    systems.employees = ids.map((id) => employee(id, String(id)));
    systems.balances = [];
    systems.requests = ids.map((id) => another(`request-${id}`, { userId: id }));
    expect((await poll()).summary).toMatchObject({ held: 200, notJudged: 250, leftForLater: 250 });
    passMinutes(5);
    await poll();
    passMinutes(5);
    await poll();
    expect(await onHold()).toHaveLength(450);
  });
});

describe("a run that must stop", () => {
  beforeEach(async () => {
    systems.requests = [another("a", { isAllDay: true })];
    await poll();
    systems.requests = [REQUEST, another("a")];
  });

  const fail = (call: string) => void systems.broken.push(call);

  it.each<[string, () => Partial<Env> | undefined]>([
    ["Leave requests can't be read", () => fail("requests")],
    ["users can't be read", () => fail("users")],
    ["employees can't be read", () => fail("unstructured")],
    ["EH has no employees", () => void systems.employees.splice(0)],
    ["the Payroll ID setting is bad", () => ({ PAYROLL_ID_SOURCE: "email" }) as unknown as Env],
    ["SEND_LEAVE is blank", () => ({ SEND_LEAVE: "" }) as unknown as Env],
  ])("judges nobody and changes nothing when %s", async (_, breakIt) => {
    const changes = breakIt() ?? {};
    await expect(poll("only:request-1,a", changes)).rejects.toThrow();
    expect(await skipped()).toEqual([["a", "all_day"]]);
  });
});
