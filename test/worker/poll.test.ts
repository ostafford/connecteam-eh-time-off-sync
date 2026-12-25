import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pollLeave } from "../../src/leave-sync.ts";
import {
  claimOf,
  employee,
  fakeSystems,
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
      another("c", { endTime: "13:00:00" }),
      another("d", { userId: 1002 }),
      another("e", { userId: 1003 }),
      another("f", { userId: 1004 }),
      another("g", { status: "pending" }),
    ];
    await poll();
    expect(await skipped()).toEqual([
      ["a", "unmapped"],
      ["b", "all_day"],
      ["c", "hours_differ"],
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
    systems.requests = [another("a", { endTime: "13:00:00" })];
    await poll();
    expect(await skipped()).toEqual([["a", "hours_differ"]]);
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
