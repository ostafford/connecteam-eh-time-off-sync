import { applyD1Migrations, reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { inject, vi } from "vitest";
import { EhCallPace } from "../../src/eh/call-pace.ts";
import type { Employee } from "../../src/employee.ts";

/** Everything here is made up. */
export const REQUEST = {
  id: "request-1",
  userId: 1001,
  policyTypeId: "type-annual",
  status: "approved",
  isAllDay: false,
  startDate: "2027-01-20",
  endDate: "2027-01-20",
  startTime: "09:00:00",
  endTime: "12:20:00",
  timezone: "Australia/Melbourne",
  duration: { units: "hours", amount: 3.33 } as { units: string; amount: number } | null,
  createdAt: 1798000000,
  replyingManagerId: 1002,
};

export function user(userId: number, isArchived = false) {
  return { userId, firstName: "Secret", lastName: "Name", isArchived, customFields: [] };
}

export function employee(id: number, externalId: string | null) {
  const name = { firstName: "Secret", surname: "Name" };
  return { id, externalId, ...name, status: "Active", endDate: null as string | null };
}

export interface Record {
  id: number;
  employeeId: number;
  leaveCategoryId: number;
  fromDate: string;
  toDate: string;
  totalHours: number;
  hoursApplied: number;
  notes: string;
  status: string;
}

/** Leave applied to a pay run, in hours. */
interface PayRun {
  id: number;
  isFinalised: boolean;
  leave: { employeeId: number; leaveCategoryId: number; hours: number }[];
}

/** An EH leave record nobody but a payroll admin made, on REQUEST's date. */
export function ehRecord(changes: Partial<Record> = {}): Record {
  return {
    id: 8001,
    employeeId: 501,
    leaveCategoryId: 701,
    fromDate: "2027-01-20T00:00:00",
    toDate: "2027-01-20T00:00:00",
    totalHours: 7.6,
    hoursApplied: 0,
    notes: "",
    status: "Approved",
    ...changes,
  };
}

/** What EH does with a create: save it and answer, or something worse. */
type OnCreate = (save: () => Record) => Response | Promise<Response>;

const answer = (body: unknown, status = 200) => Response.json(body, { status });

/**
 * Both systems, in memory, behind the Worker's own `fetch`, with a fresh
 * migrated D1 database. `calls` counts what was asked of each.
 */
export async function fakeSystems() {
  await reset();
  await applyD1Migrations(env.DB, inject("migrations"));
  // Its own tests cover the wait; here it would only slow things down.
  vi.spyOn(EhCallPace.prototype, "takeTurn").mockResolvedValue({ given: true, waitMs: 0 });

  const systems = {
    users: [user(1001), user(1002)],
    employees: [employee(501, "1001"), employee(502, "1002")],
    requests: [REQUEST],
    records: [] as Record[],
    balances: [501, 502].map((employeeId) => ({
      employeeId,
      leaveCategoryId: 701,
      accruedAmount: 40,
      unitType: "Hours",
    })),
    payRuns: [] as PayRun[],
    /** EH's hours for one date. */
    dayHours: (_date: string): number | null => 7.6,
    creates: [] as { employeeId: number; [field: string]: unknown }[],
    calls: [] as string[],
    /** Paths that answer 400, by a part of their name. */
    broken: [] as string[],
    /** More calls that answer 400, by their path. */
    failFor: (_path: string) => false,
    onCreate: ((save) => answer(save(), 201)) as OnCreate,
    /** Runs before every answer, to hold calls up. */
    before: async (_call: string) => {},
  };

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const call = `${method} ${url.pathname.split("/").filter(Boolean).at(-1)}`;
    systems.calls.push(call);
    await systems.before(call);
    if (systems.broken.some((part) => call.includes(part)) || systems.failFor(url.pathname))
      return answer({ message: "Secret detail" }, 400);

    const query = url.searchParams;
    const listed = (name: string, rows: unknown[]) => {
      const from = Number(query.get("offset"));
      const page = rows.slice(from, from + Number(query.get("limit")));
      return answer({ data: { [name]: page }, paging: { total: rows.length } });
    };
    const ehPage = (rows: { id: number }[]) => {
      const after = Number(/^Id gt (\d+)$/.exec(query.get("$filter") ?? "")?.[1] ?? 0);
      return answer(rows.filter((row) => row.id > after).slice(0, Number(query.get("$top"))));
    };
    switch (call) {
      case "GET users":
        return listed("users", systems.users);
      case "GET requests": {
        const userId = query.get("userIds");
        return listed(
          "requests",
          systems.requests.filter((one) => !userId || String(one.userId) === userId),
        );
      }
      case "GET unstructured":
        return ehPage(systems.employees);
      case "GET leaverequest": {
        const employeeId = Number(url.pathname.split("/").at(-2));
        return ehPage(systems.records.filter((one) => one.employeeId === employeeId));
      }
      case "GET leavebalances": {
        const employeeId = Number(url.pathname.split("/").at(-2));
        return answer(systems.balances.filter((one) => one.employeeId === employeeId));
      }
      case "GET estimate": {
        const hours = systems.dayHours(query.get("fromDate") ?? "");
        return answer({ leaveRequired: { hours, details: [] } });
      }
      case "GET payrun":
        return ehPage(
          systems.payRuns.map(({ id, isFinalised }) => ({
            id,
            isFinalised,
            payPeriodStarting: "2027-01-18T00:00:00",
            payPeriodEnding: "2027-01-24T00:00:00",
          })),
        );
      case "GET leaveaccrued": {
        const id = Number(url.pathname.split("/").at(-2));
        const taken = systems.payRuns.find((one) => one.id === id)?.leave ?? [];
        const lines = Object.groupBy(taken, (one) => one.employeeId);
        const leave = Object.fromEntries(
          Object.entries(lines).map(([employeeId, some]) => [
            employeeId,
            some?.map((one) => ({
              leaveCategoryId: String(one.leaveCategoryId),
              amount: -one.hours,
              accrualType: "LeaveRequest",
            })),
          ]),
        );
        return answer({ payRunId: id, leave });
      }
      case "POST leaverequest": {
        const body = JSON.parse(String(init?.body));
        systems.creates.push(body);
        return systems.onCreate(() => {
          const record = {
            id: 9000 + systems.creates.length,
            employeeId: body.employeeId,
            leaveCategoryId: body.leaveCategoryId,
            fromDate: `${body.fromDate}T00:00:00`,
            toDate: `${body.toDate}T00:00:00`,
            totalHours: body.hours,
            hoursApplied: 0,
            notes: body.notes,
            status: "Approved",
          };
          systems.records.push(record);
          return record;
        });
      }
      default:
        throw new Error(`the fake doesn't know ${call}`);
    }
  });
  return systems;
}

/** The Worker's settings, which the tests' template leaves blank. */
export function settings(sendLeave = "only:request-1"): Env {
  const values = {
    EH_BUSINESS_ID: "12345",
    PAYROLL_ID_SOURCE: "ct-user-id",
    SEND_LEAVE: sendLeave,
    CONNECTEAM_API_KEY: "test-key",
    EH_API_KEY: "test-key",
  };
  return { ...env, ...values } as Env;
}

/** Runs the create job in the employee's own object, as a queue message does. */
export async function runCreateJob(userId = 1001, sendLeave?: string): Promise<void> {
  const stub = env.EMPLOYEE.getByName(String(userId));
  await runInDurableObject(stub, (object: Employee) => {
    Object.assign(object, { env: settings(sendLeave) });
  });
  await stub.createLeave();
}

/** Moves the clock on. It keeps running, so waits and timeouts still work. */
export function passMinutes(minutes: number): void {
  const now = Date.now.bind(Date);
  const at = now();
  const start = performance.now();
  vi.spyOn(Date, "now").mockImplementation(() => at + minutes * 60_000 + performance.now() - start);
}

/** Every hold recorded, cleared ones included. */
export async function holdRows() {
  const { results } = await env.DB.prepare(
    "SELECT * FROM held_leave ORDER BY request_id, reason",
  ).all<{
    request_id: string;
    reason: string;
    figures: string;
    since: string;
    checked_at: string;
    cleared_at: string | null;
  }>();
  return results.map((row) => ({ ...row, figures: JSON.parse(row.figures) }));
}

/** What's on hold now, as `request reason`. */
export async function onHold(): Promise<string[]> {
  const rows = await holdRows();
  return rows.filter((row) => !row.cleared_at).map((row) => `${row.request_id} ${row.reason}`);
}

/** What #7 will send a "released" notice for. */
export async function released() {
  const { results } = await env.DB.prepare("SELECT request_id FROM released_leave").all();
  return results.map((row) => row.request_id);
}

/** The one Claim with this request ID, or null. */
export function claimOf(requestId = "request-1") {
  return env.DB.prepare("SELECT * FROM claims WHERE request_id = ?").bind(requestId).first();
}
