import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EhClient } from "../../src/eh/client.ts";
import { json, run } from "./fake-api.ts";
import { recorded, setUp } from "./fake-eh.ts";

const NOON = Date.UTC(2027, 0, 11, 12);

beforeEach(() => {
  vi.useFakeTimers({ now: NOON });
  vi.spyOn(Math, "random").mockReturnValue(0.5);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const ok = () => json(recorded("leave-balances"));
const down = () => json({ message: "Internal Server Error" }, 500);

describe("a read that fails in a way that may pass", () => {
  it.each([
    ["5xx", down()],
    ["408", json({}, 408)],
    ["a dropped connection", new TypeError("fetch failed")],
    ["no answer in time", "hangs" as const],
    ["429", json({}, 429)],
  ])("is tried again after %s, with a new turn", async (_, failure) => {
    const { client, eh, pace } = setUp([failure, ok()]);
    const { result } = await run(client.listLeaveBalances(501));
    expect(result.outcome).toBe("ok");
    expect(eh.sent).toHaveLength(2);
    expect(pace.taken).toHaveLength(2);
  });

  it("gives up after 3 tries", async () => {
    const { client, eh } = setUp([down(), down(), down(), ok()]);
    const { result, seconds } = await run(client.listLeaveBalances(501));
    expect(result).toEqual({
      outcome: "retryable",
      reason: "server",
      status: 500,
      detail: "Internal Server Error",
      retryAfterSeconds: null,
    });
    expect(eh.sent).toHaveLength(3);
    expect(seconds).toBe(5);
  });

  it("is tried once when the caller's queue does the retrying", async () => {
    const { client, eh } = setUp([down(), ok()], { attempts: 1 });
    const { result } = await run(client.listLeaveBalances(501));
    expect(result.outcome).toBe("retryable");
    expect(eh.sent).toHaveLength(1);
  });

  it("fails the whole list when a later page keeps failing", async () => {
    const [example] = recorded("employees");
    const page = Array.from({ length: 100 }, (_, i) => ({ ...example, id: i + 1 }));
    const { client } = setUp([json(page), down(), down(), down()]);
    const { result } = await run(client.listEmployees());
    expect(result).toMatchObject({ outcome: "retryable", reason: "server" });
    expect(result).not.toHaveProperty("data");
  });
});

describe("a read that fails for good", () => {
  it("includes a mistyped API key, which EH refuses rather than the client throwing", async () => {
    const { config, pace } = setUp([json({}, 401)]);
    const client = new EhClient({ ...config, apiKey: "key’", pace });
    const { result } = await run(client.listLeaveBalances(501));
    expect(result).toMatchObject({ outcome: "error", status: 401 });
  });

  it.each([400, 401, 403, 404])("isn't tried again on %i", async (status) => {
    const { client, eh } = setUp([json({ message: "no" }, status)]);
    const { result } = await run(client.listLeaveBalances(501));
    expect(result).toEqual({ outcome: "error", status, detail: "no" });
    expect(eh.sent).toHaveLength(1);
  });

  it("includes a redirect, so the API key never follows one", async () => {
    const { client, eh } = setUp([new Response(null, { status: 302 })]);
    const { result } = await run(client.listLeaveBalances(501));
    expect(result).toMatchObject({ outcome: "error", status: 302 });
    expect(eh.sent[0]?.redirect).toBe("manual");
  });

  it("keeps the rest of EH's answer out of the error", async () => {
    const { client } = setUp([json({ message: "no", taxFileNumber: "secret" }, 400)]);
    const { result } = await run(client.listLeaveBalances(501));
    expect(JSON.stringify(result)).not.toContain("secret");
  });
});

describe("the shared pace", () => {
  it("makes a call wait for its turn, which isn't a try", async () => {
    const { client, eh } = setUp([ok()], { turns: [{ given: true, waitMs: 750 }], attempts: 1 });
    const { result, seconds } = await run(client.listLeaveBalances(501));
    expect(result.outcome).toBe("ok");
    expect(seconds).toBe(0.75);
    expect(eh.sent).toHaveLength(1);
  });

  it("says what the call is for", async () => {
    const { client, pace } = setUp([ok()], { work: "balances" });
    await run(client.listLeaveBalances(501));
    expect(pace.taken).toEqual(["balances"]);
  });

  it("gives up after 2 minutes without a turn, having made no call", async () => {
    const { config, eh, pace } = setUp([ok()]);
    const full = async () => ({ given: false, waitMs: 30_250 });
    const client = new EhClient({ ...config, pace: { ...pace, takeTurn: full } });
    const { result, seconds } = await run(client.listLeaveBalances(501));
    expect(result).toMatchObject({
      outcome: "retryable",
      reason: "rate_limited",
      status: null,
      retryAfterSeconds: 31,
    });
    expect(seconds).toBeLessThanOrEqual(120);
    expect(eh.sent).toEqual([]);
  });

  it.each([
    [
      "with EH's reset time",
      { "x-rate-limit-reset": "2027-01-11T12:00:01.0000000Z" },
      NOON + 1_000,
    ],
    ["without one", {}, null],
  ])("is told about a 429, %s", async (_, headers, resetsAt) => {
    const { client, pace } = setUp([json({}, 429, headers)], { attempts: 1 });
    const { result } = await run(client.listLeaveBalances(501));
    expect(result).toMatchObject({ outcome: "retryable", reason: "rate_limited", status: 429 });
    expect(pace.tooMany).toEqual([resetsAt]);
  });

  it.each(["takeTurn", "tooManyRequests"] as const)("never hangs on %s", async (method) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { config, pace } = setUp([json({}, 429)]);
    const client = new EhClient({
      ...config,
      attempts: 1,
      pace: { ...pace, [method]: () => new Promise(() => {}) },
    });
    const { result, seconds } = await run(client.listLeaveBalances(501));
    expect(result.outcome).toBe("retryable");
    expect(seconds).toBe(5);
  });

  it("makes no call when it can't be reached", async () => {
    const { config, eh, pace } = setUp([ok()]);
    const client = new EhClient({
      ...config,
      pace: { ...pace, takeTurn: () => Promise.reject(new Error("overloaded")) },
    });
    const { result } = await run(client.listLeaveBalances(501));
    expect(result).toMatchObject({ outcome: "retryable", reason: "network" });
    expect(eh.sent).toEqual([]);
  });
});
