import { vi } from "vitest";

export interface Sent {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  redirect: string | undefined;
  body: unknown;
}

type Reply = Response | Error | "hangs";

/** Stands in for an API: gives each call the next reply, and records the call. */
export function fakeApi(...replies: Reply[]) {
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

/** Runs a call to its end, and says how many seconds it waited. */
export async function run<T>(call: Promise<T>): Promise<{ result: T; seconds: number }> {
  const start = Date.now();
  let end = start;
  const timed = call.then((result) => {
    end = Date.now();
    return result;
  });
  await vi.runAllTimersAsync();
  return { result: await timed, seconds: (end - start) / 1000 };
}
