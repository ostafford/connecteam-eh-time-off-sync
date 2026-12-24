import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parse } from "jsonc-parser";
import { describe, expect, it } from "vitest";
import { retryDelaySeconds } from "../../src/retry-delay.ts";

const template = parse(readFileSync("wrangler.jsonc", "utf8"));

function consumer(queue: string) {
  return template.queues.consumers.find((c: { queue: string }) => c.queue === queue);
}

describe("wrangler.jsonc", () => {
  it("never retries the queue that creates EH leave", () => {
    expect(consumer("eh-time-off-create-leave").max_retries).toBe(0);
  });

  it("retries a Balance sync for 10 to 30 minutes: past a short outage, well before the next day's", () => {
    const { max_retries } = consumer("eh-time-off-balance-sync");
    let total = 0;
    for (let attempts = 1; attempts <= max_retries; attempts++)
      total += retryDelaySeconds(attempts);
    expect(total).toBeGreaterThanOrEqual(10 * 60);
    expect(total).toBeLessThanOrEqual(30 * 60);
  });

  it("is a blank template", () => {
    expect(template.d1_databases[0].database_id).toBe("set-D1_DATABASE_ID-in-.dev.vars");
    expect(Object.values(template.vars).filter((value) => value !== "")).toEqual([]);
  });
});

it("git tracks no file that holds a deployment's values", () => {
  const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n");
  const holdsValues =
    /(^|\/)(\.dev\.vars|\.env|\.research\.env)(\.(?!example$).+)?$|wrangler\.built\.jsonc$|^clients\/(?!_example\/)/;
  expect(tracked.filter((file) => holdsValues.test(file))).toEqual([]);
});
