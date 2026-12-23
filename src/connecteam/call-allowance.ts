import { DurableObject } from "cloudflare:workers";
import type { Work } from "../http.ts";
import type { Allowance, Answer, LimitHeader, LimitHeaders, LimitWindow } from "./allowance.ts";

const LENGTH_MS: Record<LimitWindow, number> = { minute: 60_000, day: 24 * 60 * 60_000 };

/** Connecteam's Enterprise limits. The headers correct them for any other plan. */
const STARTING_LIMIT: Record<LimitWindow, number> = { minute: 200, day: 20_000 };

/** The share of each limit the work must not touch, kept for more urgent work and other integrations. */
const RESERVED_SHARE: Record<Work, number> = { leave: 0.05, balances: 0.25 };

interface Count {
  startsAt: number;
  used: number;
  limit: number;
}

/**
 * Counts every call the sync makes to Connecteam, whichever job makes it, so
 * they stay inside the account's limits together (ADR-0025). There's one object
 * for the whole deployment: get it with `callAllowance(env)`.
 *
 * Connecteam counts by clock minute and by UTC day, not over a rolling window.
 */
export class CallAllowance extends DurableObject<Env> implements Allowance {
  async take(work: Work): Promise<Answer> {
    const counts = { day: this.#read("day"), minute: this.#read("minute") };
    for (const window of ["day", "minute"] as const) {
      const { used, limit } = counts[window];
      if (used >= Math.floor(limit * (1 - RESERVED_SHARE[work])))
        return { allowed: false, limit: window, retryAfterSeconds: secondsLeft(window) };
    }
    for (const window of ["day", "minute"] as const)
      this.#write(window, { ...counts[window], used: counts[window].used + 1 });
    return { allowed: true };
  }

  async report(seen: LimitHeaders): Promise<void> {
    this.#correct("minute", seen.minute);
    this.#correct("day", seen.day);
  }

  async tooManyRequests(sentAt: number): Promise<number | null> {
    if (sentAt < windowStart("minute")) return null;
    const count = this.#read("minute");
    this.#write("minute", { ...count, used: Math.max(count.used, count.limit) });
    return secondsLeft("minute");
  }

  #correct(window: LimitWindow, seen: LimitHeader): void {
    const count = this.#read(window);
    if (seen.resetsAt !== count.startsAt + LENGTH_MS[window]) return; // About another window.
    this.#write(window, {
      ...count,
      limit: seen.limit,
      // Never lowered: Connecteam hasn't seen calls that are still on their way.
      used: Math.max(count.used, seen.limit - seen.remaining),
    });
  }

  #read(window: LimitWindow): Count {
    const startsAt = windowStart(window);
    const saved = this.ctx.storage.kv.get<Count>(window);
    if (saved?.startsAt === startsAt) return saved;
    return { startsAt, used: 0, limit: saved?.limit ?? STARTING_LIMIT[window] };
  }

  #write(window: LimitWindow, count: Count): void {
    this.ctx.storage.kv.put(window, count);
  }
}

/** The one counter every job shares. */
export function callAllowance(env: Env): Allowance {
  return env.CALL_ALLOWANCE.getByName("connecteam");
}

function windowStart(window: LimitWindow): number {
  return Math.floor(Date.now() / LENGTH_MS[window]) * LENGTH_MS[window];
}

/** A second over, in case Connecteam's clock is behind ours. */
function secondsLeft(window: LimitWindow): number {
  return Math.ceil((windowStart(window) + LENGTH_MS[window] - Date.now()) / 1000) + 1;
}
