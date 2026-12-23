import { readFileSync } from "node:fs";
import { EhClient } from "../../src/eh/client.ts";
import type { Turn } from "../../src/eh/pace.ts";
import type { Work } from "../../src/http.ts";
import { fakeApi } from "./fake-api.ts";

export const BUSINESS = "https://api.yourpayroll.com.au/api/v2/business/12345";

/**
 * A response recorded from the test business, with its IDs, names and notes made
 * up. The files named `made-up-…` have no recording: they follow the spec and
 * the results in demo-verification-checklist.md.
 */
export function recorded(name: string) {
  return JSON.parse(readFileSync(`test/fixtures/eh/${name}.json`, "utf8"));
}

/** Gives every call its turn at once unless given other answers, and records what it's told. */
export function fakePace(...turns: Turn[]) {
  const taken: Work[] = [];
  const tooMany: (number | null)[] = [];
  return {
    taken,
    tooMany,
    takeTurn: async (work: Work) => {
      taken.push(work);
      return turns.shift() ?? { given: true, waitMs: 0 };
    },
    tooManyRequests: async (resetsAt: number | null) => {
      tooMany.push(resetsAt);
    },
  };
}

/** A client whose calls get these replies, in order. */
export function setUp(
  replies: Parameters<typeof fakeApi>,
  options: { turns?: Turn[]; attempts?: number; work?: Work } = {},
) {
  const eh = fakeApi(...replies);
  const pace = fakePace(...(options.turns ?? []));
  const config = {
    apiKey: "test-key",
    businessId: "12345",
    work: options.work ?? "leave",
    fetch: eh.fetch,
    ...(options.attempts && { attempts: options.attempts }),
  } as const;
  return { client: new EhClient({ ...config, pace }), eh, pace, config };
}
