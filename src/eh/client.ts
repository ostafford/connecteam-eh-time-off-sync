import { message, type Result, retryable } from "../result.ts";
import { callEh, type EhConfig, sendOnce, waitForTurn } from "./http.ts";
import {
  EMPLOYEE_FIELDS,
  readEmployee,
  readEstimate,
  readLeaveBalance,
  readLeaveCategory,
  readLeaveRecord,
  readPayRun,
  readPayRunLeave,
} from "./read-response.ts";
import type {
  CreateResult,
  DeclineResult,
  Employee,
  LeaveBalance,
  LeaveCategory,
  LeaveEstimate,
  LeaveRecord,
  PayRun,
  PayRunLeave,
} from "./types.ts";

/** The largest page EH gives. */
const PAGE = 100;
/** The most one method takes, every page and wait included: it holds up its employee's other jobs. */
const METHOD_MS = 120_000;
/** Longer than a read gets: giving up on a create leaves its outcome unknown. */
const CREATE_MS = 30_000;

/**
 * Reads employees, leave and pay runs from EH, and creates and declines EH leave
 * records. No method throws. A list is complete or it's a failure, never part
 * of one. Pay runs are only ever read (ADR-0022).
 */
export class EhClient {
  readonly #config: EhConfig;

  constructor(config: EhConfig) {
    this.#config = config;
  }

  /** Every employee, terminated ones included. */
  listEmployees(): Promise<Result<Employee[]>> {
    return this.#list("/employee/unstructured", readEmployee, { $select: EMPLOYEE_FIELDS });
  }

  /**
   * One employee, or null when EH has nobody with that ID. It asks the list for
   * them, because EH's single-employee call always sends the whole record.
   */
  async getEmployee(employeeId: number): Promise<Result<Employee | null>> {
    const query = { $select: EMPLOYEE_FIELDS, $filter: `Id eq ${employeeId}` };
    const response = await this.#get(withQuery("/employee/unstructured", query));
    return parse(response, (body) => {
      const [employee, ...others] = rows(body).map(readEmployee);
      if (others.length > 0 || (employee && employee.id !== employeeId))
        throw new Error("EH sent employees that weren't asked for");
      return employee ?? null;
    });
  }

  listLeaveCategories(): Promise<Result<LeaveCategory[]>> {
    return this.#list("/leavecategory", readLeaveCategory);
  }

  async listLeaveBalances(employeeId: number): Promise<Result<LeaveBalance[]>> {
    const response = await this.#get(`/employee/${employeeId}/leavebalances`);
    return parse(response, (body) => rows(body).map(readLeaveBalance));
  }

  /**
   * One employee's EH leave records, in every status. There's no list for the
   * whole business, because EH's leaves some records out.
   */
  listLeaveRecords(employeeId: number): Promise<Result<LeaveRecord[]>> {
    return this.#list(`/employee/${employeeId}/leaverequest`, readLeaveRecord);
  }

  /** EH's own hours for all-day leave on these dates. It takes no times. */
  async estimateLeave(leave: {
    employeeId: number;
    leaveCategoryId: number;
    fromDate: string;
    toDate: string;
  }): Promise<Result<LeaveEstimate>> {
    const { employeeId, ...query } = leave;
    const path = `/manager/${employeeId}/leaverequest/estimate`;
    return parse(await this.#get(withQuery(path, query)), readEstimate);
  }

  /** Every pay run, finalised or not. */
  listPayRuns(): Promise<Result<PayRun[]>> {
    return this.#payRuns(Date.now() + METHOD_MS);
  }

  /** Leave applied to pay runs that aren't finalised, for every employee: part of Committed leave. */
  async listUnfinalisedPayRunLeave(): Promise<Result<PayRunLeave[]>> {
    const giveUpAt = Date.now() + METHOD_MS;
    const payRuns = await this.#payRuns(giveUpAt);
    if (payRuns.outcome !== "ok") return payRuns;

    const leave: PayRunLeave[] = [];
    // EH answers 500 to a filter on isFinalised, so the sync picks them out itself.
    for (const { id } of payRuns.data.filter((payRun) => !payRun.isFinalised)) {
      const path = withQuery(`/payrun/${id}/leaveaccrued`, { includeLeaveTaken: "true" });
      const response = await this.#get(path, giveUpAt);
      if (response.outcome === "error" && response.status === 404)
        return retryable("list_changed", "a pay run was deleted while its leave was being read");
      const found = parse(response, (body) => readPayRunLeave(body, id));
      if (found.outcome !== "ok") return found;
      leave.push(...found.data);
    }
    return { outcome: "ok", data: leave };
  }

  /**
   * Creates an EH leave record, already approved (ADR-0005). It's sent once and
   * never again, whatever happens: a second create would pay the leave twice.
   * `notes` must hold the EH marker, so a create whose outcome is unknown can be
   * looked for.
   */
  async createLeave(leave: {
    employeeId: number;
    leaveCategoryId: number;
    fromDate: string;
    toDate: string;
    hours: number;
    notes: string;
  }): Promise<CreateResult> {
    if (!Number.isFinite(leave.hours) || leave.hours <= 0)
      return { outcome: "not_created", status: null, detail: "hours must be over 0: nothing sent" };
    const refused = await waitForTurn(this.#config, Date.now() + METHOD_MS);
    if (refused) return { outcome: "not_created", status: null, detail: refused.detail };

    const path = `/employee/${leave.employeeId}/leaverequest`;
    const body = { ...leave, automaticallyApprove: true };
    const response = await sendOnce(this.#config, { method: "POST", path, body }, CREATE_MS);
    const created = parse(response, readLeaveRecord, 201);
    if (created.outcome === "ok") return { outcome: "created", record: created.data };
    const { status, detail } = created;
    // Only a 4xx says EH turned it down. 408 is the exception: EH gave up waiting.
    const turnedDown = status !== null && status >= 400 && status < 500 && status !== 408;
    return { outcome: turnedDown ? "not_created" : "unknown", status, detail };
  }

  /**
   * Declines an EH leave record. Safe to repeat: EH answers 400 when it's already
   * declined, so after a 400 the record itself says whether it's done (ADR-0013).
   */
  async declineLeave(decline: {
    employeeId: number;
    leaveRecordId: number;
    reason: string;
  }): Promise<DeclineResult> {
    const giveUpAt = Date.now() + METHOD_MS;
    const path = `/employee/${decline.employeeId}/leaverequest/${decline.leaveRecordId}`;
    const body = { reason: decline.reason };
    const request = { method: "POST", path: `${path}/decline`, body } as const;
    let response = await callEh(this.#config, request, giveUpAt);
    let detail = "EH accepted the decline, but the record is still live";
    if (response.outcome === "error" && response.status === 400) {
      detail = response.detail;
      response = await this.#get(path, giveUpAt);
    }
    const found = parse(response, readLeaveRecord);
    if (found.outcome !== "ok") return found;
    const record = found.data;
    const done = record.status === "Rejected" || record.status === "Cancelled";
    return done ? { outcome: "ok", record } : { outcome: "refused", record, detail };
  }

  #payRuns(giveUpAt: number): Promise<Result<PayRun[]>> {
    return this.#list("/payrun", readPayRun, {}, giveUpAt);
  }

  /**
   * Each page starts after the last ID of the one before, so rows that come or
   * go while it reads can't push anyone across a page break.
   */
  async #list<T extends { id: number }>(
    path: string,
    read: (row: unknown) => T,
    query: Record<string, string> = {},
    giveUpAt = Date.now() + METHOD_MS,
  ): Promise<Result<T[]>> {
    const items: T[] = [];
    let lastId = 0;
    for (;;) {
      const after: Record<string, string> = lastId > 0 ? { $filter: `Id gt ${lastId}` } : {};
      const url = withQuery(path, { ...query, $orderby: "Id", $top: PAGE, ...after });
      const page = parse(await this.#get(url, giveUpAt), (body) => rows(body).map(read));
      if (page.outcome !== "ok") return page;
      for (const item of page.data) {
        if (item.id <= lastId)
          return { outcome: "error", status: 200, detail: "the rows aren't in ID order" };
        lastId = item.id;
        items.push(item);
      }
      if (page.data.length < PAGE) return { outcome: "ok", data: items };
    }
  }

  #get(path: string, giveUpAt = Date.now() + METHOD_MS): Promise<Result<unknown>> {
    return callEh(this.#config, { method: "GET", path }, giveUpAt);
  }
}

function withQuery(path: string, query: Record<string, string | number>): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) params.append(name, String(value));
  return `${path}?${params}`;
}

function rows(body: unknown): unknown[] {
  if (!Array.isArray(body)) throw new Error("unexpected response: not a list");
  return body;
}

function parse<T>(response: Result<unknown>, read: (body: unknown) => T, status = 200): Result<T> {
  if (response.outcome !== "ok") return response;
  try {
    return { outcome: "ok", data: read(response.data) };
  } catch (error) {
    return { outcome: "error", status, detail: message(error) };
  }
}
