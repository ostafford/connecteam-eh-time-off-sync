import { type Failure, message, type Result, retryable } from "./result.ts";

/**
 * What a call is for. Leave reaches pay, so balance work gives way when a limit
 * is close.
 */
export type Work = "leave" | "balances";

/** How long a shared counter has to answer. */
export const COUNTER_MS = 5_000;
/** How many times to try a call that's safe to repeat, unless told otherwise. */
export const ATTEMPTS = 3;
const FIRST_RETRY_MS = 1_000;

/**
 * Tries a call until it works, fails for good or runs out of tries. Only for
 * calls that are safe to repeat. `permission` is asked before every try and
 * returns why the call can't go ahead, if it can't. Nothing new starts after
 * `giveUpAt` (ms), and no wait runs past it.
 */
export async function withRetries(call: {
  attempts: number;
  giveUpAt: number;
  permission: () => Promise<Failure | undefined>;
  send: () => Promise<Result<unknown>>;
}): Promise<Result<unknown>> {
  for (let attempt = 1; ; attempt++) {
    const refused = await call.permission();
    if (refused) return refused;

    const result = await call.send();
    if (result.outcome !== "retryable" || attempt >= call.attempts) return result;

    // With a time to come back at, `permission` does the waiting, for every job at once.
    const wait = result.retryAfterSeconds === null ? retryWaitMs(attempt) : 0;
    if (Date.now() + wait >= call.giveUpAt) return result;
    await sleep(wait);
  }
}

/** Sends one request, once, and reads the whole answer as text, whatever its status. */
export async function sendJson(request: {
  fetch: typeof fetch | undefined;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs: number;
}): Promise<{ outcome: "answered"; response: Response; text: string } | Failure> {
  try {
    return await withTimeout(request.timeoutMs, async (signal) => {
      const send = request.fetch ?? fetch;
      const response = await send(request.url, {
        method: request.method,
        headers: {
          accept: "application/json",
          ...request.headers,
          ...(request.body !== undefined && { "content-type": "application/json" }),
        },
        body: request.body === undefined ? null : JSON.stringify(request.body),
        redirect: "manual", // Following one could hand the API key to another site.
        signal,
      });
      return { outcome: "answered", response, text: await response.text() };
    });
  } catch (error) {
    if (error instanceof TimedOut) return retryable("timeout", error.message);
    return retryable("network", message(error));
  }
}

/** 1 s, then 4 s, give or take half, so jobs that failed together don't return together. */
function retryWaitMs(attempt: number): number {
  return FIRST_RETRY_MS * 4 ** (attempt - 1) * (0.5 + Math.random());
}

class TimedOut extends Error {}

/** Covers the whole of `work`, including reading a body that stops halfway. */
export async function withTimeout<T>(
  ms: number,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const { promise: timeout, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    reject(new TimedOut(`no answer within ${Math.round(ms / 1000)} seconds`));
    controller.abort();
  }, ms);
  try {
    return await Promise.race([work(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
