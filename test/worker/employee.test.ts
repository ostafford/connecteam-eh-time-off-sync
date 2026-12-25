import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Employee } from "../../src/employee.ts";

/** Sends a job to an employee's object, each call as its own request, as a queue message would be. */
function send<T>(connecteamUserId: string, job: () => Promise<T>): Promise<T> {
  const stub = env.EMPLOYEE.getByName(connecteamUserId);
  return runInDurableObject(stub, (employee: Employee) => employee.oneAtATime(job));
}

/** A job that waits on something outside the object, as an EH or Connecteam call does. */
function slowJob(log: string[], name: string, ms = 50): () => Promise<void> {
  return async () => {
    log.push(`${name} starts`);
    await scheduler.wait(ms);
    log.push(`${name} ends`);
  };
}

describe("one employee's jobs", () => {
  it("never overlap, even while a job waits on an outside call", async () => {
    const log: string[] = [];
    await Promise.all([
      send("1", slowJob(log, "create")),
      send("1", slowJob(log, "balance")),
      send("1", slowJob(log, "create again")),
    ]);
    expect(log).toEqual([
      "create starts",
      "create ends",
      "balance starts",
      "balance ends",
      "create again starts",
      "create again ends",
    ]);
  });

  it("carry on after one fails, and only the failed job's sender gets the error", async () => {
    const log: string[] = [];
    const failing = send("2", async () => {
      await scheduler.wait(10);
      throw new Error("EH timed out");
    });
    const next = send("2", slowJob(log, "balance"));

    await expect(failing).rejects.toThrow("EH timed out");
    await expect(next).resolves.toBeUndefined();
    expect(log).toEqual(["balance starts", "balance ends"]);
  });

  it.each(["createLeave", "syncBalances"] as const)("include %s", async (job) => {
    const log: string[] = [];
    const name = job === "createLeave" ? "5" : "6"; // createLeave needs a CT User ID.
    const ahead = send(name, slowJob(log, "job ahead"));
    const waiting = env.EMPLOYEE.getByName(name)
      [job]()
      .catch(() => {}) // The template's settings are blank, so a create job stops.
      .then(() => log.push(job));
    await Promise.all([ahead, waiting]);
    expect(log).toEqual(["job ahead starts", "job ahead ends", job]);
  });

  it("don't hold up another employee's", async () => {
    const log: string[] = [];
    await Promise.all([
      send("3", slowJob(log, "slow employee", 200)),
      send("4", slowJob(log, "quick employee", 10)),
    ]);
    expect(log.indexOf("quick employee ends")).toBeLessThan(log.indexOf("slow employee ends"));
  });
});
