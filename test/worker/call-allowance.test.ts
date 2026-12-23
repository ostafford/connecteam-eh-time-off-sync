import { evictDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LimitHeaders } from "../../src/connecteam/allowance.ts";
import type { Work } from "../../src/http.ts";

const MIDNIGHT = Date.UTC(2027, 0, 12);
const NOON = Date.UTC(2027, 0, 11, 12, 0, 0);

let calls: DurableObjectStub<import("../../src/connecteam/call-allowance.ts").CallAllowance>;
let objects = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOON });
  calls = env.CALL_ALLOWANCE.getByName(`test ${objects++}`);
});
afterEach(() => vi.useRealTimers());

/** Takes `count` calls and says how many were allowed. */
async function take(work: Work, count: number): Promise<number> {
  const answers = await Promise.all(Array.from({ length: count }, () => calls.take(work)));
  return answers.filter((answer) => answer.allowed).length;
}

/** What Connecteam's headers say at noon, unless overridden. */
function headers(overrides: Partial<LimitHeaders> = {}): LimitHeaders {
  return {
    minute: { limit: 200, remaining: 200, resetsAt: NOON + 60_000 },
    day: { limit: 20_000, remaining: 20_000, resetsAt: MIDNIGHT },
    ...overrides,
  };
}

describe("the minute limit", () => {
  it("stops leave work with 5% left and balance work with 25% left, on one shared count", async () => {
    expect(await take("balances", 300)).toBe(150);
    expect(await take("leave", 300)).toBe(40);
  });

  it("says how long until the next minute, plus a second for clocks that disagree", async () => {
    vi.setSystemTime(NOON + 20_000);
    await take("leave", 190);
    expect(await calls.take("leave")).toEqual({
      allowed: false,
      limit: "minute",
      retryAfterSeconds: 41,
    });
  });

  it("starts again on the next clock minute", async () => {
    await take("leave", 190);
    vi.setSystemTime(NOON + 60_000);
    expect(await take("leave", 300)).toBe(190);
  });
});

describe("the day limit", () => {
  it("stops balance work with 25% left and leave work with 5% left, until midnight UTC", async () => {
    await calls.report(headers({ day: { limit: 20_000, remaining: 5_000, resetsAt: MIDNIGHT } }));
    expect(await calls.take("balances")).toEqual({
      allowed: false,
      limit: "day",
      retryAfterSeconds: 12 * 60 * 60 + 1,
    });
    expect((await calls.take("leave")).allowed).toBe(true);

    await calls.report(headers({ day: { limit: 20_000, remaining: 1_000, resetsAt: MIDNIGHT } }));
    expect(await calls.take("leave")).toMatchObject({ allowed: false, limit: "day" });

    vi.setSystemTime(MIDNIGHT);
    expect((await calls.take("balances")).allowed).toBe(true);
  });
});

describe("Connecteam's own count", () => {
  it("adds calls made by other integrations", async () => {
    await calls.report(headers({ minute: { limit: 200, remaining: 60, resetsAt: NOON + 60_000 } }));
    expect(await take("leave", 300)).toBe(50);
  });

  it("never gives back calls still on their way", async () => {
    await take("leave", 100);
    await calls.report(
      headers({ minute: { limit: 200, remaining: 199, resetsAt: NOON + 60_000 } }),
    );
    expect(await take("leave", 300)).toBe(90);
  });

  it("is ignored when it's about a minute that has ended", async () => {
    vi.setSystemTime(NOON + 60_000);
    await calls.report(headers({ minute: { limit: 200, remaining: 0, resetsAt: NOON + 60_000 } }));
    expect(await take("leave", 300)).toBe(190);
  });

  it("sets the limit for a plan that allows less, and keeps it", async () => {
    await calls.report(
      headers({ minute: { limit: 100, remaining: 100, resetsAt: NOON + 60_000 } }),
    );
    expect(await take("leave", 300)).toBe(95);
    vi.setSystemTime(NOON + 60_000);
    expect(await take("leave", 300)).toBe(95);
  });
});

it("stops everyone until the next minute when Connecteam says too many requests", async () => {
  vi.setSystemTime(NOON + 45_000);
  expect(await calls.tooManyRequests(NOON + 44_000)).toBe(16);
  expect(await calls.take("leave")).toMatchObject({ allowed: false, limit: "minute" });
  vi.setSystemTime(NOON + 60_000);
  expect((await calls.take("leave")).allowed).toBe(true);
});

it("doesn't stop this minute for a call that was sent in the last one", async () => {
  vi.setSystemTime(NOON + 60_000);
  expect(await calls.tooManyRequests(NOON + 59_900)).toBeNull();
  expect((await calls.take("leave")).allowed).toBe(true);
});

it("keeps the count when the object restarts", async () => {
  await take("leave", 190);
  await evictDurableObject(calls);
  expect(await take("leave", 1)).toBe(0);
});
