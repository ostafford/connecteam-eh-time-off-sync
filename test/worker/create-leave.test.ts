import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLeaveFor } from "../../src/leave-sync.ts";
import {
  claimOf,
  employee,
  fakeSystems,
  holdRows,
  onHold,
  passMinutes,
  REQUEST,
  released,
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

const syncedLeave = async () => (await env.DB.prepare("SELECT * FROM synced_leave").all()).results;

describe("an approved part-day request", () => {
  it("is created in EH once, approved, with its hours and EH marker, and saved as Synced leave", async () => {
    await runCreateJob();
    expect(systems.creates).toEqual([
      {
        employeeId: 501,
        leaveCategoryId: 701,
        fromDate: "2027-01-20",
        toDate: "2027-01-20",
        hours: 3.33,
        notes: "CT:request-1#1",
        automaticallyApprove: true,
      },
    ]);
    expect(await syncedLeave()).toEqual([
      expect.objectContaining({
        request_id: "request-1",
        round: 1,
        connecteam_user_id: 1001,
        eh_employee_id: 501,
        policy_type_id: "type-annual",
        leave_category_id: 701,
        start_date: "2027-01-20",
        end_date: "2027-01-20",
        start_time: "09:00:00",
        end_time: "12:20:00",
        timezone: "Australia/Melbourne",
        hours: 3.33,
        eh_record_id: 9001,
        flag: null,
      }),
    ]);
  });

  it("isn't created again by a later run", async () => {
    await runCreateJob();
    await runCreateJob();
    expect(systems.creates).toHaveLength(1);
  });

  it("has its Claim saved before EH is called", async () => {
    let claimed: unknown;
    systems.onCreate = async (save) => {
      claimed = await claimOf();
      return Response.json(save(), { status: 201 });
    };
    await runCreateJob();
    expect(claimed).toMatchObject({ request_id: "request-1", eh_record_id: null, flag: null });
  });

  it("isn't sent when its Claim can't be written", async () => {
    await env.DB.exec(
      "CREATE TRIGGER no_claims BEFORE INSERT ON claims BEGIN SELECT RAISE(ABORT, 'full'); END",
    );
    await expect(runCreateJob()).rejects.toThrow();
    expect(systems.creates).toEqual([]);
  });

  it("isn't sent when it was denied after the job was queued", async () => {
    systems.requests = [{ ...REQUEST, status: "denied", duration: null }];
    await runCreateJob();
    expect(systems.creates).toEqual([]);
    expect(await claimOf()).toBeNull();
  });

  it.each([
    ["an archived user", { users: [user(1001, true), user(1002)] }],
    ["an Unmatched employee", { employees: [employee(501, null), employee(502, "1002")] }],
  ])("isn't sent for %s", async (_, change) => {
    Object.assign(systems, change);
    await runCreateJob();
    expect(systems.creates).toEqual([]);
  });
});

describe("the guard", () => {
  it.each(["off", "only:request-2"])("sends nothing with %j", async (setting) => {
    await runCreateJob(1001, setting);
    expect(systems.creates).toEqual([]);
    expect(await claimOf()).toBeNull();
  });

  it("stops the job on a blank setting", async () => {
    await expect(runCreateJob(1001, "")).rejects.toThrow(/SEND_LEAVE must be/);
    expect(systems.creates).toEqual([]);
  });

  it("sends only the requests it names", async () => {
    systems.requests = [
      REQUEST,
      { ...REQUEST, id: "request-2", startDate: "2027-01-21", endDate: "2027-01-21" },
    ];
    await runCreateJob(1001, "only:request-2");
    expect(systems.creates.map((create) => create.notes)).toEqual(["CT:request-2#1"]);
  });
});

describe("a create that doesn't work", () => {
  it.each([400, 429])("is flagged and never resent when EH refuses it with %d", async (status) => {
    systems.onCreate = () => Response.json({ message: "Secret detail" }, { status });
    await runCreateJob();
    passMinutes(11);
    await runCreateJob();
    expect(systems.creates).toHaveLength(1);
    expect(await claimOf()).toMatchObject({
      eh_record_id: null,
      flag: "refused",
      eh_status: status,
      flagged_at: expect.any(String),
    });
    expect(await syncedLeave()).toEqual([]);
  });

  it("releases its Claim when the call was never sent, so a later run can start again", async () => {
    const { EhCallPace } = await import("../../src/eh/call-pace.ts");
    const pace = vi.mocked(EhCallPace.prototype.takeTurn);
    // The last read gets its turn; the create after it doesn't.
    systems.before = async (call) => {
      if (call === "GET leavebalances")
        pace.mockResolvedValueOnce({ given: false, waitMs: 600_000 });
    };
    await runCreateJob();
    systems.before = async () => {};
    expect(systems.creates).toEqual([]);
    expect(await claimOf()).toBeNull();

    await runCreateJob();
    expect(systems.creates).toHaveLength(1);
  });

  it("saves the record's ID and flags it when EH didn't approve it", async () => {
    systems.onCreate = (save) => Response.json({ ...save(), status: "Pending" }, { status: 201 });
    await runCreateJob();
    expect(await claimOf()).toMatchObject({ eh_record_id: 9001, flag: "not_approved" });
  });
});

describe("a Claim with no answer from EH", () => {
  /** EH saves the record, then its answer is lost. */
  const loseTheAnswer = () => {
    systems.onCreate = (save) => {
      save();
      return new Response("Secret detail", { status: 502 });
    };
  };

  it("is left alone for 10 minutes, then gets its ID from the EH marker", async () => {
    loseTheAnswer();
    await runCreateJob();
    passMinutes(9);
    await runCreateJob();
    expect(await claimOf()).toMatchObject({ eh_record_id: null, flag: null });

    passMinutes(2);
    await runCreateJob();
    expect(await claimOf()).toMatchObject({ eh_record_id: 9001, flag: null });
    expect(systems.creates).toHaveLength(1);
  });

  it("is flagged, and never created again, when no record has the exact marker", async () => {
    loseTheAnswer();
    await runCreateJob();
    for (const record of systems.records) record.notes = "CT:request-1#10";
    passMinutes(11);
    await runCreateJob();
    await runCreateJob();
    expect(await claimOf()).toMatchObject({ eh_record_id: null, flag: "not_found" });
    expect(systems.creates).toHaveLength(1);
  });

  it("is flagged when two records have the marker", async () => {
    loseTheAnswer();
    await runCreateJob();
    systems.records.push(...systems.records.map((record) => ({ ...record, id: 9100 })));
    passMinutes(11);
    await runCreateJob();
    expect(await claimOf()).toMatchObject({ eh_record_id: null, flag: "found_twice" });
  });

  it("isn't judged when EH's records can't be read", async () => {
    loseTheAnswer();
    await runCreateJob();
    passMinutes(11);
    systems.broken = ["GET leaverequest"];
    await runCreateJob();
    expect(await claimOf()).toMatchObject({ eh_record_id: null, flag: null });
  });

  it("is flagged when its record already belongs to another Claim, and holds up nothing else", async () => {
    await runCreateJob();
    const at = (id: string, startTime: string, endTime: string) => [
      { ...REQUEST, id, startTime, endTime, duration: { units: "hours", amount: 1 } },
    ];
    systems.requests = at("request-2", "13:00:00", "14:00:00");
    systems.onCreate = () => new Response("", { status: 502 });
    await runCreateJob(1001, "only:request-2");
    // A person has put both markers on the first record.
    for (const record of systems.records) record.notes += " CT:request-2#1";
    passMinutes(11);
    systems.requests = at("request-3", "15:00:00", "16:00:00");
    systems.onCreate = (save) => Response.json(save(), { status: 201 });
    await runCreateJob(1001, "only:request-3");
    expect(await claimOf("request-2")).toMatchObject({ eh_record_id: null, flag: "record_taken" });
    expect(await claimOf("request-3")).toMatchObject({ eh_record_id: 9003 });
  });

  it("is looked for on the employee it was sent to, even after their External ID moves", async () => {
    loseTheAnswer();
    await runCreateJob();
    systems.employees = [employee(501, null), employee(502, "1001")];
    passMinutes(11);
    await runCreateJob();
    expect(await claimOf()).toMatchObject({ eh_employee_id: 501, eh_record_id: 9001 });
  });

  it("is recovered after a run that died mid-create, and nothing is sent twice", async () => {
    const reached = Promise.withResolvers<void>();
    systems.onCreate = (save) => {
      save();
      reached.resolve();
      return new Promise(() => {});
    };
    // The test runtime can't restart an object it aborts, so this run is just
    // abandoned: like a crash, nothing after its call to EH happens.
    void createLeaveFor(1001, settings()).catch(() => {});
    await reached.promise;

    await runCreateJob();
    expect(await claimOf()).toMatchObject({ eh_record_id: null, flag: null });
    passMinutes(11);
    await runCreateJob();
    expect(systems.creates).toHaveLength(1);
    expect(await claimOf()).toMatchObject({ eh_record_id: 9001, flag: null });
  });
});

describe("leave that's unsafe when its job runs", () => {
  const balance = (accruedAmount: number) => {
    for (const one of systems.balances) one.accruedAmount = accruedAmount;
  };

  it("is held without a Claim, though it was safe when the poll queued it", async () => {
    balance(3.32);
    await runCreateJob();
    expect(systems.creates).toEqual([]);
    expect(await claimOf()).toBeNull();
    expect(await holdRows()).toEqual([
      expect.objectContaining({
        request_id: "request-1",
        round: 1,
        connecteam_user_id: 1001,
        reason: "over_balance",
        figures: expect.objectContaining({ requested: 3.33, left: 3.32 }),
        cleared_at: null,
      }),
    ]);
  });

  it("is sent once it fits, and then counts as released, once", async () => {
    balance(0);
    await runCreateJob();
    expect(await released()).toEqual([]);
    balance(4);
    await runCreateJob();
    await runCreateJob();
    expect(systems.creates).toHaveLength(1);
    expect(await onHold()).toEqual([]);
    expect(await released()).toEqual(["request-1"]);
  });

  it("isn't released while its create is unclear", async () => {
    balance(0);
    await runCreateJob();
    balance(4);
    systems.onCreate = () => new Response("", { status: 502 });
    await runCreateJob();
    expect(await released()).toEqual([]);
  });

  it("is the second of two requests that only fit one at a time", async () => {
    balance(5);
    systems.requests = [
      { ...REQUEST, id: "request-2", startDate: "2027-01-21", endDate: "2027-01-21" },
      REQUEST,
    ];
    await runCreateJob(1001, "only:request-1,request-2");
    expect(systems.creates.map((create) => create.notes)).toEqual(["CT:request-1#1"]);
    expect(await onHold()).toEqual(["request-2 over_balance"]);
    expect((await holdRows())[0]?.figures).toMatchObject({ requested: 3.33, left: 1.67 });
  });

  it.each<[string, () => void]>([
    [
      "is no longer approved",
      () => {
        systems.requests = systems.requests.map((one) =>
          one.id === "request-2" ? { ...one, status: "denied", duration: null } : one,
        );
      },
    ],
    [
      "is now after the person's end date",
      () => {
        for (const one of systems.employees) one.endDate = "2027-01-20T00:00:00";
      },
    ],
  ])("isn't sent when it %s by the time the request before it is", async (_, change) => {
    systems.requests = [
      REQUEST,
      { ...REQUEST, id: "request-2", startDate: "2027-01-21", endDate: "2027-01-21" },
    ];
    systems.onCreate = (save) => {
      change();
      return Response.json(save(), { status: 201 });
    };
    await runCreateJob(1001, "only:request-1,request-2");
    expect(systems.creates.map((create) => create.notes)).toEqual(["CT:request-1#1"]);
  });

  it("isn't sent after an unclear create for the same person, nor held yet", async () => {
    systems.requests = [
      REQUEST,
      { ...REQUEST, id: "request-2", startDate: "2027-01-21", endDate: "2027-01-21" },
    ];
    systems.onCreate = () => new Response("", { status: 502 });
    await runCreateJob(1001, "only:request-1,request-2");
    expect(systems.creates).toHaveLength(1);
    expect(await holdRows()).toEqual([]);
  });

  it("isn't created again when the database was lost", async () => {
    await runCreateJob();
    await env.DB.exec("DELETE FROM claims");
    await runCreateJob();
    expect(systems.creates).toHaveLength(1);
    expect(await onHold()).toEqual(["request-1 already_in_eh"]);
  });

  it.each(["leaverequest", "estimate", "payrun", "leavebalances"])(
    "isn't sent, and keeps its hold, when %s can't be read",
    async (call) => {
      balance(0);
      await runCreateJob();
      const before = await holdRows();
      balance(40);
      systems.broken = [`GET ${call}`];
      await runCreateJob();
      expect(systems.creates).toEqual([]);
      expect(await holdRows()).toEqual(before);
    },
  );

  it("isn't sent when what the checks found can't be saved", async () => {
    await env.DB.exec("DROP VIEW released_leave");
    await env.DB.exec("DROP TABLE held_leave");
    await expect(runCreateJob()).rejects.toThrow();
    expect(systems.creates).toEqual([]);
  });
});

describe("two runs at once", () => {
  it("send one create when the same job is queued several times", async () => {
    await Promise.all([runCreateJob(), runCreateJob(), runCreateJob()]);
    expect(systems.creates).toHaveLength(1);
  });

  it("send one create even without the employee's line: the Claim alone stops the second", async () => {
    // Neither run gets its last read until both have asked, so both see no Claim and safe leave.
    const both = Promise.withResolvers<void>();
    let waiting = 0;
    systems.before = async (call) => {
      if (call !== "GET leavebalances") return;
      if (++waiting === 2) both.resolve();
      await both.promise;
    };
    await Promise.all([createLeaveFor(1001, settings()), createLeaveFor(1001, settings())]);
    expect(waiting).toBe(2);
    expect(systems.creates).toHaveLength(1);
    expect(await claimOf()).toMatchObject({ eh_record_id: 9001 });
  });
});

it("logs EH's answer even when it can't be saved", async () => {
  await env.DB.exec(
    "CREATE TRIGGER no_updates BEFORE UPDATE ON claims BEGIN SELECT RAISE(ABORT, 'full'); END",
  );
  systems.onCreate = () => Response.json({}, { status: 400 });
  await expect(runCreateJob()).rejects.toThrow();
  expect(logged.map((line) => JSON.parse(line))).toContainEqual(
    expect.objectContaining({ requestId: "request-1", flag: "refused", status: 400 }),
  );
});

it("never logs a name, a Payroll ID, a note or EH's own error text", async () => {
  systems.onCreate = () => Response.json({ message: "Secret detail" }, { status: 400 });
  await runCreateJob();
  expect(logged.join("\n")).toContain("request-1");
  expect(logged.join("\n")).not.toMatch(/Secret|1001|CT:/);
});
