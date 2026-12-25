import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLeaveFor } from "../../src/leave-sync.ts";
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
    // The list of employees gets its turn; the create doesn't.
    pace
      .mockResolvedValueOnce({ given: true, waitMs: 0 })
      .mockResolvedValueOnce({ given: false, waitMs: 600_000 });
    await runCreateJob();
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
    systems.requests = [{ ...REQUEST, id: "request-2" }];
    systems.onCreate = () => new Response("", { status: 502 });
    await runCreateJob(1001, "only:request-2");
    // A person has put both markers on the first record.
    for (const record of systems.records) record.notes += " CT:request-2#1";
    passMinutes(11);
    systems.requests = [{ ...REQUEST, id: "request-3" }];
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

describe("two runs at once", () => {
  it("send one create when the same job is queued several times", async () => {
    await Promise.all([runCreateJob(), runCreateJob(), runCreateJob()]);
    expect(systems.creates).toHaveLength(1);
  });

  it("send one create even without the employee's line: the Claim alone stops the second", async () => {
    // Neither run gets EH's employees until both have asked, so both see no Claim.
    const both = Promise.withResolvers<void>();
    let waiting = 0;
    systems.before = async (call) => {
      if (call !== "GET unstructured") return;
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
