import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EhClient } from "../../src/eh/client.ts";
import { json, run } from "./fake-api.ts";
import { BUSINESS, recorded, setUp } from "./fake-eh.ts";

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2027, 0, 11, 12) });
});
afterEach(() => vi.useRealTimers());

const LEAVE = {
  employeeId: 501,
  leaveCategoryId: 701,
  fromDate: "2027-02-03",
  toDate: "2027-02-04",
  hours: 15.2,
  notes: "CT:request-1#1",
};

const DECLINE = { employeeId: 501, leaveRecordId: 9001, reason: "Cancelled in Connecteam" };
const RECORD = `${BUSINESS}/employee/501/leaverequest/9001`;

function record(overrides: object = {}) {
  const [example] = recorded("leave-records");
  return { ...example, employeeId: 501, status: "Approved", ...overrides };
}

describe("creating an EH leave record", () => {
  it("sends it already approved, with the caller's notes", async () => {
    const { client, eh } = setUp([json(record({ id: 9003 }), 201)]);
    const { result } = await run(client.createLeave(LEAVE));
    expect(result).toMatchObject({ outcome: "created", record: { id: 9003, status: "Approved" } });
    expect(eh.sent).toHaveLength(1);
    expect(eh.sent[0]).toMatchObject({
      method: "POST",
      path: `${BUSINESS}/employee/501/leaverequest`,
      body: {
        employeeId: 501,
        leaveCategoryId: 701,
        fromDate: "2027-02-03",
        toDate: "2027-02-04",
        hours: 15.2,
        notes: "CT:request-1#1",
        automaticallyApprove: true,
      },
    });
  });

  it.each([
    ["no answer in time", "hangs" as const, null],
    ["a dropped connection", new TypeError("fetch failed"), null],
    ["500", json({ message: "Internal Server Error" }, 500), 500],
    ["503", json({}, 503), 503],
    ["408", json({}, 408), 408],
    ["a redirect", new Response(null, { status: 302 }), 302],
    ["a success that isn't JSON", new Response("<html>", { status: 201 }), 201],
    ["a success with no record in it", json({}, 201), 201],
  ])("is unknown after %s, and never sent again", async (_, reply, status) => {
    const { client, eh } = setUp([reply, json(record(), 201)]);
    const { result } = await run(client.createLeave(LEAVE));
    expect(result).toMatchObject({ outcome: "unknown", status });
    expect(eh.sent).toHaveLength(1);
  });

  it.each([400, 401, 403, 404, 429])(
    "is definitely not created after %i, and never sent again",
    async (status) => {
      const { client, eh } = setUp([json({ message: "no" }, status), json(record(), 201)]);
      const { result } = await run(client.createLeave(LEAVE));
      expect(result).toEqual({ outcome: "not_created", status, detail: "no" });
      expect(eh.sent).toHaveLength(1);
    },
  );

  it("tells the other jobs about a 429", async () => {
    const { client, pace } = setUp([json({}, 429)]);
    await run(client.createLeave(LEAVE));
    expect(pace.tooMany).toEqual([null]);
  });

  it("waits for its turn like any other call", async () => {
    const { client, pace } = setUp([json(record(), 201)], {
      turns: [
        { given: false, waitMs: 5_250 },
        { given: true, waitMs: 2_000 },
      ],
    });
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const { result, seconds } = await run(client.createLeave(LEAVE));
    expect(result.outcome).toBe("created");
    expect(pace.taken).toEqual(["leave", "leave"]);
    expect(seconds).toBe(7.25);
  });

  it("is definitely not created when it never got a turn", async () => {
    const { config, pace, eh } = setUp([]);
    const client = new EhClient({
      ...config,
      pace: { ...pace, takeTurn: () => Promise.reject(new Error("overloaded")) },
    });
    const { result } = await run(client.createLeave(LEAVE));
    expect(result).toMatchObject({ outcome: "not_created", status: null });
    expect(eh.sent).toEqual([]);
  });

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])("doesn't send %s hours", async (hours) => {
    const { client, eh } = setUp([]);
    const { result } = await run(client.createLeave({ ...LEAVE, hours }));
    expect(result).toMatchObject({ outcome: "not_created", status: null });
    expect(eh.sent).toEqual([]);
  });
});

describe("declining an EH leave record", () => {
  // EH's own words, from demo test E5. The first was recorded: EH sends the bare
  // sentence as JSON text, not an object. The second is assumed to look the same.
  const REPEAT =
    "Leave request status change failed. Current status, Rejected, is the same as the new status, Rejected.";
  const APPLIED =
    "Leave request status cannot be changed. It has already been applied to a pay run.";

  it("sends the reason, and is done once EH says Rejected", async () => {
    const { client, eh } = setUp([json(record({ status: "Rejected" }))]);
    const { result } = await run(client.declineLeave(DECLINE));
    expect(result).toMatchObject({ outcome: "ok", record: { id: 9001, status: "Rejected" } });
    expect(eh.sent).toHaveLength(1);
    expect(eh.sent[0]).toMatchObject({
      method: "POST",
      path: `${RECORD}/decline`,
      body: { reason: "Cancelled in Connecteam" },
    });
  });

  it.each(["Rejected", "Cancelled"])(
    "is done when EH refuses because it's already %s",
    async (status) => {
      const { client, eh } = setUp([json(REPEAT, 400), json(record({ status }))]);
      const { result } = await run(client.declineLeave(DECLINE));
      expect(result).toMatchObject({ outcome: "ok", record: { status } });
      expect(eh.sent.map((call) => [call.method, call.path])).toEqual([
        ["POST", `${RECORD}/decline`],
        ["GET", RECORD],
      ]);
    },
  );

  it("is refused when the leave is in a pay run, with the record as it stands", async () => {
    const { client } = setUp([json(APPLIED, 400), json(record({ hoursApplied: 15.2 }))]);
    const { result } = await run(client.declineLeave(DECLINE));
    expect(result).toMatchObject({
      outcome: "refused",
      record: { status: "Approved", hoursApplied: 15.2 },
      detail: APPLIED,
    });
  });

  it("is refused, not done, when EH says yes but the record is still live", async () => {
    const { client } = setUp([json(record())]);
    const { result } = await run(client.declineLeave(DECLINE));
    expect(result).toMatchObject({ outcome: "refused", record: { status: "Approved" } });
  });

  it.each([
    ["no answer in time", "hangs" as const],
    ["5xx", json({}, 503)],
    ["429", json({}, 429)],
  ])("is tried again after %s, even if the first try worked", async (_, failure) => {
    const { client, eh } = setUp([
      failure,
      json(REPEAT, 400),
      json(record({ status: "Rejected" })),
    ]);
    const { result } = await run(client.declineLeave(DECLINE));
    expect(result.outcome).toBe("ok");
    expect(eh.sent).toHaveLength(3);
  });

  it("isn't done when the record can't be read after a 400", async () => {
    const { client } = setUp([json(REPEAT, 400), json({}, 503)], { attempts: 1 });
    const { result } = await run(client.declineLeave(DECLINE));
    expect(result).toMatchObject({ outcome: "retryable", reason: "server" });
  });

  it("fails for good when EH doesn't have the record", async () => {
    const { client, eh } = setUp([json(recorded("not-found"), 404)]);
    const { result } = await run(client.declineLeave(DECLINE));
    expect(result).toEqual({ outcome: "error", status: 404, detail: "Not Found" });
    expect(eh.sent).toHaveLength(1);
  });
});

it("has no way to change a pay run", () => {
  const methods = Object.getOwnPropertyNames(EhClient.prototype);
  expect(methods.sort()).toEqual([
    "constructor",
    "createLeave",
    "declineLeave",
    "estimateLeave",
    "getEmployee",
    "listEmployees",
    "listLeaveBalances",
    "listLeaveCategories",
    "listLeaveRecords",
    "listPayRuns",
    "listUnfinalisedPayRunLeave",
  ]);
});
