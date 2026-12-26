import { describe, expect, it } from "vitest";
import { json } from "./fake-api.ts";
import { BUSINESS, recorded, setUp } from "./fake-eh.ts";

/** Employees with the IDs `from` to `to`, in the recorded shape. */
function employees(from: number, to: number) {
  const [example] = recorded("employees");
  return Array.from({ length: to - from + 1 }, (_, i) => ({ ...example, id: from + i }));
}

describe("reading employees", () => {
  it("logs in with the API key as the username and no password", async () => {
    const { client, eh } = setUp([json([])]);
    await client.listEmployees();
    expect(eh.sent[0]?.headers.get("authorization")).toBe("Basic dGVzdC1rZXk6"); // "test-key:"
    expect(eh.sent[0]?.path).toBe(`${BUSINESS}/employee/unstructured`);
  });

  it("asks EH to leave out everything the sync doesn't need", async () => {
    const { client, eh } = setUp([json([]), json([])]);
    await client.listEmployees();
    await client.getEmployee(501);
    for (const call of eh.sent)
      expect(call.query.get("$select")).toBe("Id,ExternalId,FirstName,Surname,Status,EndDate");
  });

  it("reads who they are, their status and their end date, and nothing else EH sends", async () => {
    const rows = recorded("employees").map((row: object) => ({ ...row, taxFileNumber: "secret" }));
    const { client } = setUp([json(rows)]);
    expect(await client.listEmployees()).toEqual({
      outcome: "ok",
      data: [
        {
          id: 501,
          externalId: "1001",
          firstName: "Alex",
          surname: "Example",
          status: "Active",
          endDate: null,
        },
        {
          id: 502,
          externalId: null,
          firstName: "Sam",
          surname: "Sample",
          status: "Active",
          endDate: null,
        },
        {
          id: 503,
          externalId: "1003",
          firstName: "Kim",
          surname: "Placeholder",
          status: "Terminated",
          endDate: "2027-01-29",
        },
      ],
    });
  });

  it("follows every page, each starting after the last ID it saw", async () => {
    const { client, eh } = setUp([
      json(employees(1, 100)),
      json(employees(101, 200)),
      json(employees(201, 203)),
    ]);
    const result = await client.listEmployees();
    expect(result.outcome === "ok" && result.data.map((employee) => employee.id)).toEqual(
      Array.from({ length: 203 }, (_, i) => i + 1),
    );
    expect(eh.sent.map((call) => call.query.get("$filter"))).toEqual([
      null,
      "Id gt 100",
      "Id gt 200",
    ]);
    for (const call of eh.sent) {
      expect(call.query.get("$orderby")).toBe("Id");
      expect(call.query.get("$top")).toBe("100");
    }
  });

  it("asks again after a full page, in case there's more", async () => {
    const { client } = setUp([json(employees(1, 100)), json([])]);
    expect(await client.listEmployees()).toMatchObject({ outcome: "ok", data: { length: 100 } });
  });

  it.each([
    ["the rows aren't in ID order", [json([...employees(2, 2), ...employees(1, 1)])]],
    ["EH sends the same page again", [json(employees(1, 100)), json(employees(1, 100))]],
  ])("fails the whole list when %s, because someone could be missing", async (_, replies) => {
    const { client } = setUp(replies);
    const result = await client.listEmployees();
    expect(result).toMatchObject({ outcome: "error" });
    expect(result).not.toHaveProperty("data");
  });

  it("gets one employee, or null when EH has nobody with that ID", async () => {
    const [alex] = recorded("employees");
    const { client, eh } = setUp([json([alex]), json([])]);
    expect(await client.getEmployee(501)).toMatchObject({ outcome: "ok", data: { id: 501 } });
    expect(await client.getEmployee(999)).toEqual({ outcome: "ok", data: null });
    expect(eh.sent.map((call) => call.query.get("$filter"))).toEqual(["Id eq 501", "Id eq 999"]);
  });

  it("won't take another employee for the one it asked for", async () => {
    const { client } = setUp([json(recorded("employees"))]);
    expect(await client.getEmployee(502)).toMatchObject({ outcome: "error" });
  });

  it("names the field, never its value, when an employee isn't the shape it expects", async () => {
    const [alex] = recorded("employees");
    const { client } = setUp([json([{ ...alex, status: "private words" }])]);
    expect(await client.listEmployees()).toEqual({
      outcome: "error",
      status: 200,
      detail: "unexpected response: status",
    });
  });
});

describe("reading leave", () => {
  it("lists leave categories with their unit and whether EH tracks a balance", async () => {
    const { client, eh } = setUp([json(recorded("leave-categories"))]);
    expect(await client.listLeaveCategories()).toEqual({
      outcome: "ok",
      data: [
        { id: 701, name: "Annual Leave", leaveUnitType: "Hours", isBalanceUntracked: false },
        { id: 702, name: "Compassionate Leave", leaveUnitType: "Days", isBalanceUntracked: true },
        {
          id: 703,
          name: "Unpaid Pandemic Leave",
          leaveUnitType: "Weeks",
          isBalanceUntracked: false,
        },
      ],
    });
    expect(eh.sent[0]?.path).toBe(`${BUSINESS}/leavecategory`);
  });

  it("lists one employee's leave balances", async () => {
    const { client, eh } = setUp([json(recorded("leave-balances"))]);
    expect(await client.listLeaveBalances(503)).toEqual({
      outcome: "ok",
      data: [
        { leaveCategoryId: 701, accruedAmount: 8, unitType: "Hours" },
        { leaveCategoryId: 703, accruedAmount: 0, unitType: "Weeks" },
      ],
    });
    expect(eh.sent[0]?.path).toBe(`${BUSINESS}/employee/503/leavebalances`);
  });

  it("lists one employee's EH leave records in every status, with their EH markers", async () => {
    const { client, eh } = setUp([json(recorded("leave-records"))]);
    const result = await client.listLeaveRecords(503);
    expect(result).toMatchObject({ outcome: "ok", data: { length: 2 } });
    expect(result.outcome === "ok" && result.data[0]).toEqual({
      id: 9001,
      employeeId: 503,
      leaveCategoryId: 701,
      fromDate: "2027-01-18",
      toDate: "2027-01-19",
      totalHours: 15.2,
      hoursApplied: 0,
      notes: "CT:request-1#1",
      status: "Cancelled",
    });
    expect(eh.sent[0]?.path).toBe(`${BUSINESS}/employee/503/leaverequest`);
    expect(eh.sent[0]?.query.get("$orderby")).toBe("Id");
  });

  it("estimates the hours a leave request needs", async () => {
    const { client, eh } = setUp([json(recorded("estimate"))]);
    const result = await client.estimateLeave({
      employeeId: 501,
      leaveCategoryId: 701,
      fromDate: "2027-01-18",
      toDate: "2027-01-19",
    });
    expect(result).toEqual({
      outcome: "ok",
      data: {
        hours: 15.2,
        details: [
          "Number of week days: 2",
          "Of those days, 0 are public holidays",
          "Assessing 2 days at 7.6 hours per day",
          "Leave estimate: 15.2 hours",
        ],
      },
    });
    expect(eh.sent[0]?.path).toBe(`${BUSINESS}/manager/501/leaverequest/estimate`);
    expect(Object.fromEntries(eh.sent[0]?.query ?? [])).toEqual({
      fromDate: "2027-01-18",
      toDate: "2027-01-19",
      leaveCategoryId: "701",
    });
  });

  // Made up: no employee in the test business gets an estimate without hours.
  it.each([{ leaveRequired: null }, { leaveRequired: { hours: null, details: null } }])(
    "gives null hours when EH gives none: %j",
    async (reply) => {
      const { client } = setUp([json(reply)]);
      const result = await client.estimateLeave({
        employeeId: 501,
        leaveCategoryId: 701,
        fromDate: "2027-01-18",
        toDate: "2027-01-19",
      });
      expect(result).toEqual({ outcome: "ok", data: { hours: null, details: [] } });
    },
  );
});

// Made up: the test business has no pay runs.
describe("reading pay runs", () => {
  it("lists every pay run, finalised or not", async () => {
    const { client, eh } = setUp([json(recorded("made-up-pay-runs"))]);
    expect(await client.listPayRuns()).toEqual({
      outcome: "ok",
      data: [
        { id: 801, periodStarting: "2027-01-04", periodEnding: "2027-01-10", isFinalised: true },
        { id: 802, periodStarting: "2027-01-18", periodEnding: "2027-01-24", isFinalised: false },
      ],
    });
    expect(eh.sent[0]?.path).toBe(`${BUSINESS}/payrun`);
  });

  it("gives the leave applied to pay runs that aren't finalised, and no accruals", async () => {
    const { client, eh } = setUp([
      json(recorded("made-up-pay-runs")),
      json(recorded("made-up-pay-run-leave")),
    ]);
    expect(await client.listUnfinalisedPayRunLeave()).toEqual({
      outcome: "ok",
      data: [
        { payRunId: 802, employeeId: 501, leaveCategoryId: 701, hours: 7.6 },
        // Typed into the pay run by a payroll admin, with no leave record.
        { payRunId: 802, employeeId: 502, leaveCategoryId: 701, hours: 3.8 },
      ],
    });
    expect(eh.sent.map((call) => call.path)).toEqual([
      `${BUSINESS}/payrun`,
      `${BUSINESS}/payrun/802/leaveaccrued`,
    ]);
    expect(eh.sent[1]?.query.get("includeLeaveTaken")).toBe("true");
  });

  it("can be read again when a draft was deleted halfway", async () => {
    const { client } = setUp([
      json(recorded("made-up-pay-runs")),
      json(recorded("not-found"), 404),
    ]);
    expect(await client.listUnfinalisedPayRunLeave()).toMatchObject({
      outcome: "retryable",
      reason: "list_changed",
    });
  });

  it("fails when a pay run's leave can't be read, never leaving it out", async () => {
    const reply = recorded("made-up-pay-run-leave");
    reply.leave["501"][1].amount = null;
    const { client } = setUp([json(recorded("made-up-pay-runs")), json(reply)]);
    expect(await client.listUnfinalisedPayRunLeave()).toMatchObject({ outcome: "error" });
  });
});
