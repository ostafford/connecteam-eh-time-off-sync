import { evictDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Work } from "../../src/http.ts";

const NOON = Date.UTC(2027, 0, 11, 12, 0, 0);

let pace: DurableObjectStub<import("../../src/eh/call-pace.ts").EhCallPace>;
let objects = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOON });
  pace = env.EH_CALL_PACE.getByName(`test ${objects++}`);
});
afterEach(() => vi.useRealTimers());

function takeTurns(work: Work, count: number) {
  return Promise.all(Array.from({ length: count }, () => pace.takeTurn(work)));
}

it("spaces out calls from every job, 4 a second", async () => {
  const turns = await takeTurns("leave", 5);
  expect(turns).toEqual([0, 250, 500, 750, 1000].map((waitMs) => ({ given: true, waitMs })));
});

it("doesn't save up turns while nothing is calling", async () => {
  await takeTurns("leave", 1);
  vi.setSystemTime(NOON + 60_000);
  expect((await takeTurns("leave", 3)).map((turn) => turn.waitMs)).toEqual([0, 250, 500]);
});

it("books balance work 5 seconds ahead at most, so leave gets in soon", async () => {
  const turns = await takeTurns("balances", 100);
  expect(turns.filter((turn) => turn.given)).toHaveLength(21); // 0 to 5 s, every 250 ms.
  expect(turns.at(-1)).toEqual({ given: false, waitMs: 5_250 });
  expect(await pace.takeTurn("leave")).toEqual({ given: true, waitMs: 5_250 });
});

it("books leave work 30 seconds ahead at most", async () => {
  const turns = await takeTurns("leave", 200);
  expect(turns.filter((turn) => turn.given)).toHaveLength(121);
  expect(turns.at(-1)).toEqual({ given: false, waitMs: 30_250 });
});

it("gives no new turn before EH's reset time after a 429", async () => {
  await pace.tooManyRequests(NOON + 3_000);
  expect(await pace.takeTurn("leave")).toEqual({ given: true, waitMs: 3_000 });
});

it.each([
  ["EH doesn't say when", null],
  ["the time has already passed", NOON - 1_000],
])("waits a second after a 429 when %s", async (_, resetsAt) => {
  await pace.tooManyRequests(resetsAt);
  expect(await pace.takeTurn("leave")).toEqual({ given: true, waitMs: 1_000 });
});

it("never lets a wrong reset time stop calls for more than a minute", async () => {
  await pace.tooManyRequests(NOON + 24 * 60 * 60_000);
  vi.setSystemTime(NOON + 60_000);
  expect(await pace.takeTurn("leave")).toEqual({ given: true, waitMs: 0 });
});

it("never brings turns forward after a 429", async () => {
  await takeTurns("leave", 21);
  await pace.tooManyRequests(null);
  expect(await pace.takeTurn("leave")).toEqual({ given: true, waitMs: 5_250 });
});

it("keeps its place when the object restarts", async () => {
  await takeTurns("leave", 4);
  await evictDurableObject(pace);
  expect(await pace.takeTurn("leave")).toEqual({ given: true, waitMs: 1_000 });
});
