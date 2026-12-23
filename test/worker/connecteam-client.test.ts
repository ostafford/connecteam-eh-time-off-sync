import { env } from "cloudflare:workers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Work } from "../../src/connecteam/allowance.ts";
import { callAllowance } from "../../src/connecteam/call-allowance.ts";
import { ConnecteamClient } from "../../src/connecteam/client.ts";

// Fixed, so the test can't straddle a minute or midnight.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2027, 0, 11, 12) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function clientFor(work: Work) {
  return new ConnecteamClient({ apiKey: "test-key", work, allowance: callAllowance(env) });
}

it("shares one count between clients: balance work stops while leave work carries on", async () => {
  const fetched = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json(
      { data: { policyTypes: [] } },
      {
        headers: {
          "x-ratelimit-minute-limit": "200",
          "x-ratelimit-minute-remaining": "190",
          "x-ratelimit-minute-reset": `${Date.UTC(2027, 0, 11, 12, 1) / 1000}.0`,
          "x-ratelimit-day-limit": "20000",
          "x-ratelimit-day-remaining": "4999",
          "x-ratelimit-day-reset": `${Date.UTC(2027, 0, 12) / 1000}.0`,
        },
      },
    ),
  );

  expect(await clientFor("leave").listPolicyTypes()).toEqual({ outcome: "ok", data: [] });
  expect(await clientFor("balances").listPolicyTypes()).toMatchObject({
    outcome: "retryable",
    reason: "daily_limit",
  });
  expect(await clientFor("leave").listPolicyTypes()).toEqual({ outcome: "ok", data: [] });
  expect(fetched).toHaveBeenCalledTimes(2);
});
