import type { Work } from "../http.ts";

/**
 * A turn to call EH. When it's given, wait `waitMs` and then call. When it
 * isn't, too many calls are already waiting: ask again after about that long.
 */
export interface Turn {
  given: boolean;
  waitMs: number;
}

/** Spaces out calls to EH, for every job at once. `EhCallPace` is the real one. */
export interface Pace {
  /** Ask before every call. */
  takeTurn(work: Work): Promise<Turn>;
  /**
   * EH answered 429. No new turn starts before `resetsAt` (ms), kept between
   * a second and a minute from now; null means a second. Turns already given go
   * ahead.
   */
  tooManyRequests(resetsAt: number | null): Promise<void>;
}
