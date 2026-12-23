import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, inject, it } from "vitest";
import worker from "../../src/index.ts";

const run = (cron: string) => worker.scheduled(createScheduledController({ cron }));

it("handles every cron in wrangler.jsonc", async () => {
  const crons = inject("crons");
  expect(crons).toHaveLength(2);
  for (const cron of crons) await expect(run(cron)).resolves.toBeUndefined();
});

it("refuses a cron it doesn't know", async () => {
  await expect(run("0 0 1 1 *")).rejects.toThrow("0 0 1 1 *");
});

it("reaches the D1 database", async () => {
  expect(await env.DB.prepare("SELECT 1 AS ok").first("ok")).toBe(1);
});
