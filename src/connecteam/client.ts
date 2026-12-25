import { ATTEMPTS } from "../http.ts";
import { list, number, object } from "../read-fields.ts";
import { message, type Result, retryable } from "../result.ts";
import { callConnecteam, type HttpConfig } from "./http.ts";
import {
  readBalance,
  readCustomFieldDefinition,
  readLeaveRequest,
  readPolicyType,
  readUser,
} from "./read-response.ts";
import type { Balance, CustomFieldDefinition, LeaveRequest, PolicyType, User } from "./types.ts";

/** The largest pages Connecteam gives. */
const USERS_PAGE = 500;
const TIME_OFF_PAGE = 100;
/** Not a known limit: enough for most accounts in one call. */
const CUSTOM_FIELDS_PAGE = 100;
/**
 * Rows each page repeats from the one before. Requests that start on the same
 * day swap places between identical calls, so pages that only touch can miss one.
 */
const PAGE_OVERLAP = 10;
/** The most one method takes, every page and wait included: it holds up its employee's other jobs. */
const METHOD_MS = 120_000;

type Query = Record<string, string | number | string[] | undefined>;

interface Listing<T> {
  path: string;
  query: Query;
  pageSize: number;
  /** The field of `data` that holds the rows. */
  rows: string;
  read: (row: unknown) => T;
  id: (item: T) => string | number;
}

/**
 * Reads users, custom fields, time-off policy types, balances and Leave requests from
 * Connecteam, and sets balances. Every method returns a `Result`; none throws.
 * A list is complete or it's a failure, never part of one.
 */
export class ConnecteamClient {
  readonly #config: HttpConfig;

  constructor(config: HttpConfig) {
    this.#config = config;
  }

  /** Every user, archived ones included. */
  listUsers(): Promise<Result<User[]>> {
    return this.#list({
      path: "/users/v1/users",
      query: { userStatus: "all" },
      pageSize: USERS_PAGE,
      rows: "users",
      read: readUser,
      id: (user) => user.userId,
    });
  }

  /**
   * Every custom field the account has, whoever has filled it in. For the setup
   * check. Connecteam gives no total, so it reads until a page brings nothing new.
   */
  async listCustomFields(): Promise<Result<CustomFieldDefinition[]>> {
    const giveUpAt = Date.now() + METHOD_MS;
    const fields = new Map<number, CustomFieldDefinition>();
    for (;;) {
      const before = fields.size;
      const url = withQuery("/users/v1/custom-fields", {
        limit: CUSTOM_FIELDS_PAGE,
        offset: before,
      });
      const page = parse(await this.#call("GET", url, giveUpAt), (data) =>
        list(data, "customFields").map(readCustomFieldDefinition),
      );
      if (page.outcome !== "ok") return page;
      for (const field of page.data) fields.set(field.id, field);
      if (fields.size === before) return { outcome: "ok", data: [...fields.values()] };
    }
  }

  async listPolicyTypes(): Promise<Result<PolicyType[]>> {
    const response = await this.#call("GET", "/time-off/v1/policy-types");
    return parse(response, (data) => list(data, "policyTypes").map(readPolicyType));
  }

  /**
   * Leave requests in every status that overlap the dates, which can be at most
   * 365 days apart. `pollWindow` gives the Reconciliation poll's dates.
   */
  listLeaveRequests(window: {
    startDate: string;
    endDate: string;
    userId?: number;
  }): Promise<Result<LeaveRequest[]>> {
    return this.#list({
      path: "/time-off/v1/requests",
      query: {
        startDate: window.startDate,
        endDate: window.endDate,
        statuses: ["approved", "pending", "denied"], // Connecteam's default is approved only.
        userIds: window.userId,
      },
      pageSize: TIME_OFF_PAGE,
      rows: "requests",
      read: readLeaveRequest,
      id: (request) => request.id,
    });
  }

  /**
   * The balances of the employees named. Anyone not on the policy type is left out.
   *
   * It doesn't page: Connecteam lists balances in no fixed order and gives no
   * total, so pages could miss someone and nothing would show it.
   */
  async listBalances(policyTypeId: string, userIds: number[]): Promise<Result<Balance[]>> {
    const giveUpAt = Date.now() + METHOD_MS;
    const balances: Balance[] = [];
    for (let from = 0; from < userIds.length; from += TIME_OFF_PAGE) {
      const named = userIds.slice(from, from + TIME_OFF_PAGE).map(String);
      const url = withQuery(balancesPath(policyTypeId), { userIds: named, limit: TIME_OFF_PAGE });
      const page = parse(await this.#call("GET", url, giveUpAt), (data) =>
        list(data, "balances").map(readBalance),
      );
      if (page.outcome !== "ok") return page;
      balances.push(...page.data);
    }
    return { outcome: "ok", data: balances };
  }

  /** Overwrites the balance, so it's safe to repeat. Returns what Connecteam saved. */
  async setBalance(
    policyTypeId: string,
    userId: number,
    balance: number,
  ): Promise<Result<Balance>> {
    if (!Number.isFinite(balance))
      return { outcome: "error", status: null, detail: "balance isn't a number: nothing sent" };
    const path = `${balancesPath(policyTypeId)}/${userId}`;
    const response = await this.#call("PUT", path, undefined, { balance });
    return parse(response, (data) => readBalance(data.balance));
  }

  /** Reads the list again when it changed under us, before giving up on it. */
  async #list<T>(listing: Listing<T>): Promise<Result<T[]>> {
    const giveUpAt = Date.now() + METHOD_MS;
    const attempts = this.#config.attempts ?? ATTEMPTS;
    for (let attempt = 1; ; attempt++) {
      const result = await this.#readList(listing, giveUpAt);
      const changed = result.outcome === "retryable" && result.reason === "list_changed";
      if (!changed || attempt >= attempts) return result;
    }
  }

  async #readList<T>(listing: Listing<T>, giveUpAt: number): Promise<Result<T[]>> {
    const { pageSize } = listing;
    const items = new Map<string | number, T>();
    for (let offset = 0; ; offset += pageSize - PAGE_OVERLAP) {
      const url = withQuery(listing.path, { ...listing.query, limit: pageSize, offset });
      const page = parse(await this.#call("GET", url, giveUpAt), (data, body) => ({
        rows: list(data, listing.rows).map(listing.read),
        total: number(object(body.paging, "paging"), "total"),
      }));
      if (page.outcome !== "ok") return page;

      const { rows, total } = page.data;
      for (const row of rows) items.set(listing.id(row), row);
      if (rows.length === pageSize && offset + pageSize < total) continue;
      // Rows that joined, left or moved while we read leave the count wrong.
      if (items.size !== total) return listChanged(items.size, total);
      return { outcome: "ok", data: [...items.values()] };
    }
  }

  #call(
    method: "GET" | "PUT",
    path: string,
    giveUpAt = Date.now() + METHOD_MS,
    body?: unknown,
  ): Promise<Result<unknown>> {
    return callConnecteam(this.#config, method, path, giveUpAt, body);
  }
}

function balancesPath(policyTypeId: string): string {
  return `/time-off/v1/policy-types/${encodeURIComponent(policyTypeId)}/balances`;
}

function withQuery(path: string, query: Query): string {
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(query))
    for (const one of Array.isArray(value) ? value : [value])
      if (one !== undefined) params.append(name, String(one));
  return `${path}?${params}`;
}

function parse<T>(
  response: Result<unknown>,
  read: (data: Record<string, unknown>, body: Record<string, unknown>) => T,
): Result<T> {
  if (response.outcome !== "ok") return response;
  try {
    const body = object(response.data, "body");
    return { outcome: "ok", data: read(object(body.data, "data"), body) };
  } catch (error) {
    return { outcome: "error", status: 200, detail: message(error) };
  }
}

function listChanged(read: number, total: number): Result<never> {
  return retryable(
    "list_changed",
    `the list changed while it was being read: ${read} rows read, ${total} expected`,
  );
}
