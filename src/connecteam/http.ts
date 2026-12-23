import type { Allowance, LimitHeader, LimitHeaders, LimitWindow, Work } from "./allowance.ts";
import type { Result, RetryReason } from "./types.ts";

const BASE_URL = "https://api.connecteam.com";
const ATTEMPT_MS = 15_000;
/** How long the call counter has to answer. */
const COUNTER_MS = 5_000;
export const ATTEMPTS = 3;
const FIRST_RETRY_MS = 1_000;

export interface HttpConfig {
  apiKey: string;
  /** What the calls are for: balance work gives way when a limit is close. */
  work: Work;
  /** The count every job shares: `callAllowance(env)`. */
  allowance: Allowance;
  /**
   * How many times to try each call, and each list that changes while it's read; 3 by default. Use 1 in a job whose queue
   * retries it, or the two multiply (ADR-0025).
   */
  attempts?: number;
  fetch?: typeof fetch;
}

type Failure = Exclude<Result<never>, { outcome: "ok" }>;

/**
 * One JSON call to Connecteam, kept inside its limits and retried when the
 * failure may pass. Only for calls that are safe to repeat. Nothing new starts
 * after `giveUpAt` (ms), and no wait runs past it.
 */
export async function callConnecteam(
  config: HttpConfig,
  method: "GET" | "PUT",
  path: string,
  giveUpAt: number,
  body?: unknown,
): Promise<Result<unknown>> {
  const attempts = config.attempts ?? ATTEMPTS;
  for (let attempt = 1; ; attempt++) {
    const refused = await waitForPermission(config, giveUpAt);
    if (refused) return refused;

    const result = await sendOnce(config, method, path, giveUpAt, body);
    if (result.outcome !== "retryable" || attempt >= attempts) return result;

    // With a time to come back at, the allowance does the waiting, for every job at once.
    const wait = result.retryAfterSeconds === null ? retryWaitMs(attempt) : 0;
    if (Date.now() + wait >= giveUpAt) return result;
    await sleep(wait);
  }
}

/** Returns nothing once the call may go ahead, or why it can't. */
async function waitForPermission(
  { allowance, work }: HttpConfig,
  giveUpAt: number,
): Promise<Failure | undefined> {
  for (;;) {
    if (Date.now() >= giveUpAt) return retryable("timeout", "ran out of time before the call");
    let answer: Awaited<ReturnType<Allowance["take"]>>;
    try {
      answer = await withTimeout(COUNTER_MS, () => allowance.take(work));
    } catch (error) {
      return retryable("network", `couldn't reach the call counter: ${message(error)}`);
    }
    if (answer.allowed) return;
    const { limit, retryAfterSeconds } = answer;
    if (limit === "day")
      return retryable("daily_limit", "the day's calls are used up", { retryAfterSeconds });
    const wait = retryAfterSeconds * 1000;
    if (Date.now() + wait >= giveUpAt)
      return retryable("rate_limited", "the minute's calls are used up", { retryAfterSeconds });
    await sleep(wait);
  }
}

async function sendOnce(
  config: HttpConfig,
  method: string,
  path: string,
  giveUpAt: number,
  body: unknown,
): Promise<Result<unknown>> {
  const sentAt = Date.now();
  let response: Response;
  let text: string;
  try {
    [response, text] = await withTimeout(
      Math.min(ATTEMPT_MS, giveUpAt - sentAt),
      async (signal) => {
        const send = config.fetch ?? fetch;
        const answer = await send(`${BASE_URL}${path}`, {
          method,
          headers: {
            accept: "application/json",
            "x-api-key": config.apiKey,
            ...(body !== undefined && { "content-type": "application/json" }),
          },
          body: body === undefined ? null : JSON.stringify(body),
          redirect: "manual", // Following one could hand the API key to another site.
          signal,
        });
        return [answer, await answer.text()];
      },
    );
  } catch (error) {
    if (error instanceof TimedOut) return retryable("timeout", error.message);
    return retryable("network", message(error));
  }

  const { status } = response;
  const detail = text.slice(0, 300);
  const seen = readLimits(response.headers);
  if (seen) await tell(() => config.allowance.report(seen));
  if (status === 429) {
    const retryAfterSeconds = await tell(() => config.allowance.tooManyRequests(sentAt));
    return retryable("rate_limited", detail, { status, retryAfterSeconds });
  }
  if (status >= 500) return retryable("server", detail, { status });
  if (!response.ok) return { outcome: "error", status, detail };
  try {
    return { outcome: "ok", data: JSON.parse(text) };
  } catch {
    return { outcome: "error", status, detail: "the response isn't JSON" };
  }
}

/** Connecteam already answered, so a counter that can't be told is logged, not a failure. */
async function tell<T>(work: () => Promise<T>): Promise<T | null> {
  try {
    return await withTimeout(COUNTER_MS, work);
  } catch (error) {
    console.warn(
      JSON.stringify({
        message: "Couldn't tell the Connecteam call counter",
        error: message(error),
      }),
    );
    return null;
  }
}

/** Error responses mostly come without these headers. */
function readLimits(headers: Headers): LimitHeaders | null {
  const minute = readLimit(headers, "minute");
  const day = readLimit(headers, "day");
  return minute && day && { minute, day };
}

function readLimit(headers: Headers, window: LimitWindow): LimitHeader | null {
  const read = (name: string) =>
    Number.parseFloat(headers.get(`x-ratelimit-${window}-${name}`) ?? "");
  const seen = {
    limit: read("limit"),
    remaining: read("remaining"),
    resetsAt: read("reset") * 1000,
  };
  return Object.values(seen).every(Number.isFinite) ? seen : null;
}

/** 1 s, then 4 s, give or take half, so jobs that failed together don't return together. */
function retryWaitMs(attempt: number): number {
  return FIRST_RETRY_MS * 4 ** (attempt - 1) * (0.5 + Math.random());
}

class TimedOut extends Error {}

/** Covers the whole of `work`, including reading a body that stops halfway. */
async function withTimeout<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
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

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryable(
  reason: RetryReason,
  detail: string,
  more: { status?: number; retryAfterSeconds?: number | null } = {},
): Failure {
  return { outcome: "retryable", reason, status: null, detail, retryAfterSeconds: null, ...more };
}

export function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
