import {
  ATTEMPTS,
  COUNTER_MS,
  sendJson,
  sleep,
  type Work,
  withRetries,
  withTimeout,
} from "../http.ts";
import { type Failure, message, type Result, retryable } from "../result.ts";
import type { Allowance, LimitHeader, LimitHeaders, LimitWindow } from "./allowance.ts";

const BASE_URL = "https://api.connecteam.com";
const ATTEMPT_MS = 15_000;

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
  return withRetries({
    attempts: config.attempts ?? ATTEMPTS,
    giveUpAt,
    permission: () => waitForPermission(config, giveUpAt),
    send: () => sendOnce(config, method, path, giveUpAt, body),
  });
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
  const answer = await sendJson({
    fetch: config.fetch,
    method,
    url: `${BASE_URL}${path}`,
    headers: { "x-api-key": config.apiKey },
    body,
    timeoutMs: Math.min(ATTEMPT_MS, giveUpAt - sentAt),
  });
  if (answer.outcome !== "answered") return answer;

  const { response, text } = answer;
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
