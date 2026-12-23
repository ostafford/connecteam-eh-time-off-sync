import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ehCallPace } from "../../src/eh/call-pace.ts";
import { EhClient } from "../../src/eh/client.ts";

const NOON = Date.UTC(2027, 0, 11, 12);

// Fixed, so the waits don't depend on how fast the test runs.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOON });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("spaces out calls from separate clients through one shared pace", async () => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json([]));
  const waits: number[] = [];
  const pace = ehCallPace(env);
  const recording = {
    takeTurn: async (work: "leave" | "balances") => {
      const turn = await pace.takeTurn(work);
      waits.push(turn.waitMs);
      return { ...turn, waitMs: 0 };
    },
    tooManyRequests: (resetsAt: number | null) => pace.tooManyRequests(resetsAt),
  };
  const clientFor = (work: "leave" | "balances") =>
    new EhClient({ apiKey: "test-key", businessId: "12345", work, pace: recording });

  expect(await clientFor("leave").listLeaveBalances(501)).toEqual({ outcome: "ok", data: [] });
  expect(await clientFor("balances").listLeaveBalances(502)).toEqual({ outcome: "ok", data: [] });
  expect(await clientFor("leave").listLeaveBalances(503)).toEqual({ outcome: "ok", data: [] });
  expect(waits).toEqual([0, 250, 500]);
});
