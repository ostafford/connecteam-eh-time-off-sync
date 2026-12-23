import { readFileSync } from "node:fs";
import type { Allowance, Answer, LimitHeaders } from "../../src/connecteam/allowance.ts";
import type { Work } from "../../src/http.ts";

export { fakeApi as fakeConnecteam } from "./fake-api.ts";

/** A response recorded from the demo account, with its IDs, names and notes made up. */
export function recorded(name: string) {
  return JSON.parse(readFileSync(`test/fixtures/connecteam/${name}.json`, "utf8"));
}

/** Allows every call unless given other answers, and records what it's told. */
export function fakeAllowance(...answers: Answer[]) {
  const taken: Work[] = [];
  const reports: LimitHeaders[] = [];
  const tooMany: number[] = [];
  const allowance: Allowance = {
    take: async (work) => {
      taken.push(work);
      return answers.shift() ?? { allowed: true };
    },
    report: async (seen) => {
      reports.push(seen);
    },
    tooManyRequests: async (sentAt) => {
      tooMany.push(sentAt);
      return 30;
    },
  };
  return { ...allowance, taken, reports, tooMany };
}
