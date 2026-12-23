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
import type { Pace } from "./pace.ts";

const BASE_URL = "https://api.yourpayroll.com.au/api/v2/business";
const ATTEMPT_MS = 15_000;

export interface EhConfig {
  apiKey: string;
  businessId: string;
  /** What the calls are for: balance work gives way when many calls are waiting. */
  work: Work;
  /** The pace every job shares: `ehCallPace(env)`. */
  pace: Pace;
  /**
   * How many times to try each read and decline; 3 by default. Use 1 in a job
   * whose queue retries it, or the two multiply. A create is only ever sent once.
   */
  attempts?: number;
  fetch?: typeof fetch;
}

export interface EhRequest {
  method: "GET" | "POST";
  /** After the business: `/leavecategory`. */
  path: string;
  body?: unknown;
}

/** One call to EH, kept to the shared pace and retried when the failure may pass. */
export function callEh(
  config: EhConfig,
  request: EhRequest,
  giveUpAt: number,
): Promise<Result<unknown>> {
  return withRetries({
    attempts: config.attempts ?? ATTEMPTS,
    giveUpAt,
    permission: () => waitForTurn(config, giveUpAt),
    send: () => sendOnce(config, request, Math.min(ATTEMPT_MS, giveUpAt - Date.now())),
  });
}

/** Returns nothing once the call may go ahead, or why it can't. */
export async function waitForTurn(
  { pace, work }: EhConfig,
  giveUpAt: number,
): Promise<Failure | undefined> {
  for (;;) {
    if (Date.now() >= giveUpAt) return retryable("timeout", "ran out of time before the call");
    let turn: Awaited<ReturnType<Pace["takeTurn"]>>;
    try {
      turn = await withTimeout(COUNTER_MS, () => pace.takeTurn(work));
    } catch (error) {
      return retryable("network", `couldn't reach the EH call pace: ${message(error)}`);
    }
    // Jobs that were turned away together don't ask again together.
    const wait = turn.given ? turn.waitMs : turn.waitMs * (0.5 + Math.random());
    if (Date.now() + wait >= giveUpAt)
      return retryable("rate_limited", "too many calls to EH are waiting", {
        retryAfterSeconds: Math.ceil(turn.waitMs / 1000),
      });
    if (wait > 0) await sleep(wait);
    if (turn.given) return;
  }
}

/** Sends the call once. Ask for a turn first. */
export async function sendOnce(
  config: EhConfig,
  { method, path, body }: EhRequest,
  timeoutMs: number,
): Promise<Result<unknown>> {
  const answer = await sendJson({
    fetch: config.fetch,
    method,
    url: `${BASE_URL}/${encodeURIComponent(config.businessId)}${path}`,
    headers: { authorization: basicAuth(config.apiKey) },
    body,
    timeoutMs,
  });
  if (answer.outcome !== "answered") return answer;

  const { response, text } = answer;
  const { status } = response;
  if (status === 429) {
    await reportTooMany(config.pace, response.headers);
    return retryable("rate_limited", errorText(text), { status });
  }
  if (status === 408) return retryable("timeout", errorText(text), { status });
  if (status >= 500) return retryable("server", errorText(text), { status });
  if (!response.ok) return { outcome: "error", status, detail: errorText(text) };
  try {
    return { outcome: "ok", data: JSON.parse(text) };
  } catch {
    return { outcome: "error", status, detail: "the response isn't JSON" };
  }
}

/** The key is the username, with no password. `btoa` alone throws on a character past Latin-1. */
function basicAuth(apiKey: string): string {
  return `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(`${apiKey}:`)))}`;
}

/** EH already answered, so a pace that can't be told is logged, not a failure. */
async function reportTooMany(pace: Pace, headers: Headers): Promise<void> {
  const resetsAt = Date.parse(headers.get("x-rate-limit-reset") ?? "");
  try {
    await withTimeout(COUNTER_MS, () =>
      pace.tooManyRequests(Number.isNaN(resetsAt) ? null : resetsAt),
    );
  } catch (error) {
    console.warn(
      JSON.stringify({ message: "Couldn't tell the EH call pace", error: message(error) }),
    );
  }
}

/**
 * EH's own sentence about what went wrong. It comes as bare text or as a field
 * of an object. Anything else in the body stays out.
 */
function errorText(text: string): string {
  try {
    const body = JSON.parse(text);
    const found = [body, body?.message, body?.detail, body?.title].find(
      (one) => typeof one === "string",
    );
    if (found) return found.slice(0, 300);
  } catch {}
  return "EH gave no reason";
}
