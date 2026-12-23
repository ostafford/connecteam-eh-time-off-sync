import { readFileSync } from "node:fs";
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { parse } from "jsonc-parser";
import { defineConfig } from "vitest/config";

const { triggers } = parse(readFileSync("wrangler.jsonc", "utf8"));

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
        test: {
          name: "worker",
          include: ["test/worker/**/*.test.ts"],
          provide: { crons: triggers.crons },
        },
      },
    ],
  },
});
