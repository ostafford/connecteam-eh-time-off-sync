import { expect, it } from "vitest";
import { readSendLeave, requestsToSend } from "../../src/send-leave.ts";

it("sends nothing when it's off", () => {
  expect(requestsToSend("off")).toEqual(new Set());
});

it("sends only the requests named", () => {
  expect(requestsToSend("only:6b29f3,6b29f4")).toEqual(new Set(["6b29f3", "6b29f4"]));
});

it.each(["", "on", "all", "true", "only:", "only:a,,b", "only:*", "only:a, b", "6b29f3"])(
  "has no way to send everything, and refuses %j",
  (setting) => {
    expect(readSendLeave(setting)).toBeNull();
    expect(() => requestsToSend(setting)).toThrow(/^SEND_LEAVE must be /);
  },
);
