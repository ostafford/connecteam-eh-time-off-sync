import { expect, it } from "vitest";
import { leaveTypeMapping } from "../../src/leave-type-mapping.ts";

// vitest.config.ts swaps the clone's own file for test/fixtures/leave-types.json.
it("gives the Worker each pair's IDs, and nothing else", () => {
  expect(leaveTypeMapping()).toEqual([
    { policyTypeId: "type-annual", leaveCategoryId: 701 },
    { policyTypeId: "type-personal", leaveCategoryId: 704 },
  ]);
});
