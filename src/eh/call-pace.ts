import { DurableObject } from "cloudflare:workers";
import type { Work } from "../http.ts";
import type { Pace, Turn } from "./pace.ts";

/** 4 calls a second. EH allows 5, and calls can bunch up on their way there. */
const GAP_MS = 250;
/** How far ahead each kind of work can book. Balance work books less, so leave gets in soon. */
const BOOK_AHEAD_MS: Record<Work, number> = { leave: 30_000, balances: 5_000 };
/** The pause after a 429: at least this, and at most a minute whatever EH's header says. */
const MIN_PAUSE_MS = 1_000;
const MAX_PAUSE_MS = 60_000;

/**
 * Gives every call to EH a turn, whichever job makes it, so together they stay
 * inside EH's 5 a second (ADR-0026). There's one object for the whole
 * deployment: get it with `ehCallPace(env)`.
 */
export class EhCallPace extends DurableObject<Env> implements Pace {
  async takeTurn(work: Work): Promise<Turn> {
    const now = Date.now();
    const turnAt = Math.max(now, this.#nextTurnAt);
    const waitMs = turnAt - now;
    if (waitMs > BOOK_AHEAD_MS[work]) return { given: false, waitMs };
    this.#nextTurnAt = turnAt + GAP_MS;
    return { given: true, waitMs };
  }

  async tooManyRequests(resetsAt: number | null): Promise<void> {
    const now = Date.now();
    const pauseMs = Math.min(Math.max((resetsAt ?? now) - now, MIN_PAUSE_MS), MAX_PAUSE_MS);
    this.#nextTurnAt = Math.max(this.#nextTurnAt, now + pauseMs);
  }

  /** Stored, because an idle object can be dropped while the turns it gave are still to come. */
  get #nextTurnAt(): number {
    return this.ctx.storage.kv.get<number>("nextTurnAt") ?? 0;
  }

  set #nextTurnAt(at: number) {
    this.ctx.storage.kv.put("nextTurnAt", at);
  }
}

/** The one pace every job shares. */
export function ehCallPace(env: Env): Pace {
  return env.EH_CALL_PACE.getByName("eh");
}
