import type { D1Migration } from "cloudflare:test";
import "vitest";

declare module "vitest" {
  /** Passed in by vitest.config.ts: code in the Workers runtime can't read files. */
  interface ProvidedContext {
    crons: string[];
    migrations: D1Migration[];
  }
}
