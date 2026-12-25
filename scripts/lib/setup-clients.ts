/** What the setup checks share for calling Connecteam and EH from a person's computer. */
import type { Allowance } from "../../src/connecteam/allowance.ts";
import type { Pace } from "../../src/eh/pace.ts";
import type { Failure } from "../../src/result.ts";
import type { Check } from "./deploy-config.ts";

export const API_KEY: Check = {
  isValid: () => true,
  mustBe: "the API key made for this integration",
};

/**
 * Stand-ins for the counters the Worker's jobs share, which only exist inside a
 * Worker. One run makes a handful of calls, so there's nothing to count, only
 * EH's calls to space out. After a 429 the clients wait 1 s, then 4 s.
 */
export const allowance: Allowance = {
  take: async () => ({ allowed: true }),
  report: async () => {},
  tooManyRequests: async () => null,
};
export const pace: Pace = {
  takeTurn: async () => ({ given: true, waitMs: 250 }),
  tooManyRequests: async () => {},
};

/** Why a read failed, without `detail`, which can hold the other system's own text. */
export function failureReason(failure: Failure): string {
  if (failure.status === 200) return "its answer couldn't be understood";
  if (failure.status !== null) return `it answered ${failure.status}`;
  return failure.outcome === "retryable" && failure.reason === "timeout"
    ? "it didn't answer in time"
    : "it couldn't be reached";
}
