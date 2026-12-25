import { expect, it } from "vitest";
import { ehMarker, hasEhMarker } from "../../src/eh-marker.ts";

it("is the text ADR-0011 sets", () => {
  expect(ehMarker("6b29f3", 1)).toBe("CT:6b29f3#1");
});

it.each([
  ["CT:x#1", true],
  ["Checked by payroll. CT:x#1, ok", true],
  ["CT:x#10 and CT:x#1", true],
  ["CT:x#10", false],
  ["CT:x#2", false],
  ["CT:ax#1", false],
  ["CT:xa#1", false],
  ["", false],
  [null, false],
])("finds CT:x#1 in %j: %s", (notes, found) => {
  expect(hasEhMarker(notes, "x", 1)).toBe(found);
});
