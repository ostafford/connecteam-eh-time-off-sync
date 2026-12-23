import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Answer } from "../../src/connecteam/allowance.ts";
import { ConnecteamClient } from "../../src/connecteam/client.ts";
import { fakeAllowance, fakeConnecteam, json, recorded } from "./fake-connecteam.ts";

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2027, 0, 11, 12) });
});
afterEach(() => vi.useRealTimers());

const ok = () => json(recorded("policy-types"));
const down = () => json({ message: "down" }, 503);

/** Runs a call to its end, and says how many seconds it waited. */
async function run<T>(call: Promise<T>): Promise<{ result: T; seconds: number }> {
  const start = Date.now();
  let end = start;
  const timed = call.then((result) => {
    end = Date.now();
    return result;
  });
  await vi.runAllTimersAsync();
  return { result: await timed, seconds: (end - start) / 1000 };
}

function setUp(replies: Parameters<typeof fakeConnecteam>, answers: Answer[] = [], attempts?: 1) {
  const connecteam = fakeConnecteam(...replies);
  const allowance = fakeAllowance(...answers);
  const client = new ConnecteamClient({
    apiKey: "test-key",
    work: "leave",
    allowance,
    fetch: connecteam.fetch,
    ...(attempts && { attempts }),
  });
  return { client, connecteam, allowance };
}

describe("a call that fails in a way that may pass", () => {
  it.each([
    ["5xx", down()],
    ["a dropped connection", new TypeError("fetch failed")],
    ["no answer in time", "hangs" as const],
    ["429", json({}, 429)],
  ])("is tried again after %s", async (_, failure) => {
    const { client, connecteam } = setUp([failure, ok()]);
    const { result } = await run(client.listPolicyTypes());
    expect(result.outcome).toBe("ok");
    expect(connecteam.sent).toHaveLength(2);
  });

  it("covers setting a balance, which is safe to repeat", async () => {
    const saved = { userId: 1001, units: "hours", balance: 20, policyId: "p" };
    const { client, connecteam } = setUp([down(), json({ data: { balance: saved } })]);
    const { result } = await run(client.setBalance("policy-type-1", 1001, 20));
    expect(result).toEqual({ outcome: "ok", data: saved });
    expect(connecteam.sent.map((c) => c.body)).toEqual([{ balance: 20 }, { balance: 20 }]);
  });

  it("gives up after 3 tries, waiting longer before each", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const { client, connecteam } = setUp([down(), down(), down(), ok()]);
    const { result, seconds } = await run(client.listPolicyTypes());
    expect(result).toEqual({
      outcome: "retryable",
      reason: "server",
      status: 503,
      detail: '{"message":"down"}',
      retryAfterSeconds: null,
    });
    expect(connecteam.sent).toHaveLength(3);
    expect(seconds).toBe(1 + 4);
  });

  it("is tried once when the caller's queue does the retrying", async () => {
    const { client, connecteam } = setUp([down(), ok()], [], 1);
    const { result } = await run(client.listPolicyTypes());
    expect(result).toMatchObject({ outcome: "retryable", reason: "server" });
    expect(connecteam.sent).toHaveLength(1);
  });

  it("fails the whole list when a later page keeps failing", async () => {
    const [example] = recorded("requests").data.requests;
    const rows = Array.from({ length: 100 }, (_, i) => ({ ...example, id: `r${i}` }));
    const firstPage = json({ data: { requests: rows }, paging: { offset: 100, total: 150 } });
    const { client } = setUp([firstPage, down(), down(), down()]);
    const { result } = await run(
      client.listLeaveRequests({ startDate: "2027-01-01", endDate: "2027-02-01" }),
    );
    expect(result).toMatchObject({ outcome: "retryable", reason: "server" });
    expect(result).not.toHaveProperty("data");
  });

  it("takes 2 minutes at most, however many pages a list has", async () => {
    const [example] = recorded("requests").data.requests;
    const page = (from: number) =>
      json({
        data: {
          requests: Array.from({ length: 100 }, (_, i) => ({ ...example, id: `r${from + i}` })),
        },
        paging: { offset: 0, total: 1000 },
      });
    const wait: Answer = { allowed: false, limit: "minute", retryAfterSeconds: 50 };
    const go: Answer = { allowed: true };
    const { client } = setUp(
      [page(0), page(90), page(180), page(270)],
      [wait, go, wait, go, wait, go, wait, go],
    );
    const { result, seconds } = await run(
      client.listLeaveRequests({ startDate: "2027-01-01", endDate: "2027-02-01" }),
    );
    expect(result).toMatchObject({ outcome: "retryable", reason: "rate_limited" });
    expect(seconds).toBe(100);
  });

  it("times out after 15 seconds, even when the answer stops halfway", async () => {
    const stalled = () => new Response(new ReadableStream({ start() {} }));
    const { client } = setUp([stalled()], [], 1);
    const { result, seconds } = await run(client.listPolicyTypes());
    expect(result).toMatchObject({ outcome: "retryable", reason: "timeout", status: null });
    expect(seconds).toBe(15);
  });
});

describe("a call that fails for good", () => {
  it.each([400, 401, 403, 404, 422])("isn't tried again on %i", async (status) => {
    const { client, connecteam } = setUp([json({ detail: "no" }, status)]);
    const { result } = await run(client.listPolicyTypes());
    expect(result).toEqual({ outcome: "error", status, detail: '{"detail":"no"}' });
    expect(connecteam.sent).toHaveLength(1);
  });

  it("includes an answer that isn't JSON", async () => {
    const { client } = setUp([new Response("<html>")]);
    const { result } = await run(client.listPolicyTypes());
    expect(result).toMatchObject({ outcome: "error", status: 200 });
  });

  it("includes a redirect, so the API key never follows one", async () => {
    const { client, connecteam } = setUp([
      new Response(null, { status: 302, headers: { location: "https://elsewhere.example" } }),
    ]);
    const { result } = await run(client.listPolicyTypes());
    expect(result).toMatchObject({ outcome: "error", status: 302 });
    expect(connecteam.sent[0]?.redirect).toBe("manual");
  });
});

describe("Connecteam's limits", () => {
  const LIMITS = {
    "x-ratelimit-minute-limit": "200",
    "x-ratelimit-minute-remaining": "192",
    "x-ratelimit-minute-reset": "1798024560.0",
    "x-ratelimit-day-limit": "20000",
    "x-ratelimit-day-remaining": "18411",
    "x-ratelimit-day-reset": "1798070400.0",
  };

  it("counts every attempt, not just every call", async () => {
    const { client, allowance } = setUp([down(), down(), ok()]);
    await run(client.listPolicyTypes());
    expect(allowance.taken).toEqual(["leave", "leave", "leave"]);
  });

  it("passes on what the headers say", async () => {
    const { client, allowance } = setUp([json(recorded("policy-types"), 200, LIMITS)]);
    await run(client.listPolicyTypes());
    expect(allowance.reports).toEqual([
      {
        minute: { limit: 200, remaining: 192, resetsAt: 1798024560000 },
        day: { limit: 20000, remaining: 18411, resetsAt: 1798070400000 },
      },
    ]);
  });

  it("passes on nothing when they're missing, as they are on errors", async () => {
    const { client, allowance } = setUp([json({}, 404)]);
    await run(client.listPolicyTypes());
    expect(allowance.reports).toEqual([]);
  });

  it("makes the call wait for the next minute, which isn't a try", async () => {
    const { client, connecteam } = setUp(
      [ok()],
      [{ allowed: false, limit: "minute", retryAfterSeconds: 41 }],
      1,
    );
    const { result, seconds } = await run(client.listPolicyTypes());
    expect(result.outcome).toBe("ok");
    expect(seconds).toBe(41);
    expect(connecteam.sent).toHaveLength(1);
  });

  it("ends the wait after 2 minutes, saying when to come back", async () => {
    const full: Answer = { allowed: false, limit: "minute", retryAfterSeconds: 50 };
    const { client, connecteam } = setUp([ok()], [full, full, full]);
    const { result, seconds } = await run(client.listPolicyTypes());
    expect(result).toMatchObject({
      outcome: "retryable",
      reason: "rate_limited",
      status: null,
      retryAfterSeconds: 50,
    });
    expect(seconds).toBe(100);
    expect(connecteam.sent).toEqual([]);
  });

  it("makes no call once the day's are used up, and doesn't wait", async () => {
    const { client, connecteam } = setUp(
      [ok()],
      [{ allowed: false, limit: "day", retryAfterSeconds: 43_201 }],
    );
    const { result, seconds } = await run(client.listPolicyTypes());
    expect(result).toMatchObject({
      outcome: "retryable",
      reason: "daily_limit",
      retryAfterSeconds: 43_201,
    });
    expect(seconds).toBe(0);
    expect(connecteam.sent).toEqual([]);
  });

  it("tells the other jobs about a 429, and says when to come back", async () => {
    const { client, allowance } = setUp([json({}, 429)], [], 1);
    const { result } = await run(client.listPolicyTypes());
    expect(allowance.tooMany).toEqual([Date.UTC(2027, 0, 11, 12)]);
    expect(result).toMatchObject({
      outcome: "retryable",
      reason: "rate_limited",
      status: 429,
      retryAfterSeconds: 30,
    });
  });

  it("backs off after a 429 when the counter gives no wait", async () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const { connecteam, allowance } = setUp([json({}, 429), ok()]);
    const client = new ConnecteamClient({
      apiKey: "test-key",
      work: "leave",
      fetch: connecteam.fetch,
      allowance: { ...allowance, tooManyRequests: async () => null },
    });
    const { result, seconds } = await run(client.listPolicyTypes());
    expect(result.outcome).toBe("ok");
    expect(seconds).toBe(1);
  });

  it.each(["take", "report", "tooManyRequests"] as const)(
    "never hangs on the counter's %s",
    async (method) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const { connecteam, allowance } = setUp([json({}, 429, LIMITS)]);
      const client = new ConnecteamClient({
        apiKey: "test-key",
        work: "leave",
        attempts: 1,
        fetch: connecteam.fetch,
        allowance: { ...allowance, [method]: () => new Promise(() => {}) },
      });
      const { result, seconds } = await run(client.listPolicyTypes());
      expect(result.outcome).toBe("retryable");
      expect(seconds).toBeLessThanOrEqual(15);
    },
  );

  it("makes no call when the counter can't be reached", async () => {
    const { connecteam, allowance } = setUp([ok()]);
    const client = new ConnecteamClient({
      apiKey: "test-key",
      work: "leave",
      attempts: 1,
      fetch: connecteam.fetch,
      allowance: { ...allowance, take: () => Promise.reject(new Error("overloaded")) },
    });
    const { result } = await run(client.listPolicyTypes());
    expect(result).toMatchObject({ outcome: "retryable", reason: "network" });
    expect(connecteam.sent).toEqual([]);
  });

  it("keeps a good answer when the counter can't be told about it", async () => {
    const { connecteam, allowance } = setUp([json(recorded("policy-types"), 200, LIMITS)]);
    const client = new ConnecteamClient({
      apiKey: "test-key",
      work: "leave",
      fetch: connecteam.fetch,
      allowance: { ...allowance, report: () => Promise.reject(new Error("overloaded")) },
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = await run(client.listPolicyTypes());
    expect(result.outcome).toBe("ok");
    expect(connecteam.sent).toHaveLength(1);
  });
});
