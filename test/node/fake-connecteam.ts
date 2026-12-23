import { readFileSync } from "node:fs";
import type { Allowance, Answer, LimitHeaders, Work } from "../../src/connecteam/allowance.ts";

export interface Sent {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  redirect: string | undefined;
  body: unknown;
}

type Reply = Response | Error | "hangs";

/** Stands in for api.connecteam.com: gives each call the next reply, and records the call. */
export function fakeConnecteam(...replies: Reply[]) {
  const sent: Sent[] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    sent.push({
      method: init?.method ?? "GET",
      path: url.origin + url.pathname,
      query: url.searchParams,
      headers: new Headers(init?.headers),
      redirect: init?.redirect,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    const reply = replies.shift();
    if (!reply) throw new Error("the fake has no reply left");
    if (reply === "hangs")
      return new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    if (reply instanceof Error) throw reply;
    return reply;
  };
  return { fetch: fakeFetch, sent };
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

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
