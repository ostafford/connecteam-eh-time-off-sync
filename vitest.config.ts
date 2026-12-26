import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { parse } from "jsonc-parser";
import { defineConfig } from "vitest/config";

const { triggers } = parse(readFileSync("wrangler.jsonc", "utf8"));

const migrations = await readD1Migrations("migrations");

export default defineConfig({
  test: {
    projects: [
      {
        // Plain Node: the config template and the deploy script's checks.
        test: { name: "node", include: ["test/node/**/*.test.ts"], environment: "node" },
      },
      {
        // Inside the Workers runtime, with local D1, queues and Durable Objects.
        plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
        resolve: {
          alias: [
            {
              // Never this clone's own mapping, which may be a real client's.
              find: /^.*\/clients\/self\/leave-types\.json$/,
              replacement: resolve("test/fixtures/leave-types.json"),
            },
          ],
        },
        test: {
          name: "worker",
          include: ["test/worker/**/*.test.ts"],
          provide: { crons: triggers.crons, migrations },
        },
      },
    ],
  },
});
