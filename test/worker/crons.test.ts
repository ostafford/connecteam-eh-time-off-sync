import { createScheduledController } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, inject, it, vi } from "vitest";
import worker from "../../src/index.ts";

const run = (cron: string) => worker.scheduled(createScheduledController({ cron }));

it("runs the poll every 5 minutes and the Balance sync daily, as wrangler.jsonc schedules them", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  for (const cron of inject("crons")) await run(cron);
  expect(log.mock.calls).toEqual([
    [expect.stringContaining("Reconciliation poll")],
    [expect.stringContaining("Daily Balance sync")],
  ]);
});

it("refuses a cron it doesn't know", async () => {
  await expect(run("0 0 1 1 *")).rejects.toThrow("0 0 1 1 *");
});

it("reaches the D1 database", async () => {
  expect(await env.DB.prepare("SELECT 1 AS ok").first("ok")).toBe(1);
});
