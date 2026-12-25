import { DurableObject } from "cloudflare:workers";
import { createLeaveFor } from "./leave-sync.ts";

/**
 * One employee, named by Connecteam user ID. Every job that touches the
 * employee's leave or balances runs here, one at a time (ADR-0024).
 */
export class Employee extends DurableObject<Env> {
  #lastJob: Promise<unknown> = Promise.resolve();

  /** Creates the EH leave records the employee is missing. */
  createLeave(): Promise<void> {
    return this.oneAtATime(() => createLeaveFor(Number(this.ctx.id.name), this.env));
  }

  /** Balance sync for the employee. Does nothing yet (#10). */
  syncBalances(): Promise<void> {
    return this.oneAtATime(async () => {});
  }

  /**
   * Runs `job` once every job already waiting has finished, whether those worked
   * or not. A Durable Object doesn't do this itself: it takes the next request
   * while the current one waits on an outside API call.
   *
   * Call it from this class only; it's public so tests can reach it.
   *
   * A job that never settles blocks the employee's line, so every outside call
   * in a job needs a timeout.
   */
  oneAtATime<T>(job: () => Promise<T>): Promise<T> {
    const result = this.#lastJob.then(job);
    this.#lastJob = result.catch(() => {}); // `result` still carries the error to the caller.
    return result;
  }
}
