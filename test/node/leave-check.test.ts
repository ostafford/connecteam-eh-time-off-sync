import { describe, expect, it } from "vitest";
import type { LeaveRequest } from "../../src/connecteam/types.ts";
import { checkRequest } from "../../src/leave-check.ts";

const MAPPING = [{ policyTypeId: "type-annual", leaveCategoryId: 701 }];

function request(changes: Partial<LeaveRequest> = {}): LeaveRequest {
  return {
    id: "request-1",
    userId: 1001,
    policyTypeId: "type-annual",
    status: "approved",
    isAllDay: false,
    startDate: "2027-01-20",
    endDate: "2027-01-20",
    startTime: "09:00:00",
    endTime: "13:00:00",
    timezone: "Australia/Melbourne",
    duration: { units: "hours", amount: 4 },
    createdAt: 1798000000,
    replyingManagerId: 1002,
    ...changes,
  };
}
const check = (changes: Partial<LeaveRequest> = {}) => checkRequest(request(changes), MAPPING);
const hours = (amount: number) => ({ units: "hours", amount });

describe("a request that can be sent", () => {
  it("carries the details to send, and the hours between its times", () => {
    expect(check()).toEqual({
      outcome: "ok",
      leave: {
        requestId: "request-1",
        round: 1,
        connecteamUserId: 1001,
        policyTypeId: "type-annual",
        leaveCategoryId: 701,
        startDate: "2027-01-20",
        endDate: "2027-01-20",
        startTime: "09:00:00",
        endTime: "13:00:00",
        timezone: "Australia/Melbourne",
        hours: 4,
      },
    });
  });

  it.each([
    ["12:20:00", 3.33, 3.33],
    ["12:20:00", 3.3333333, 3.33],
    ["12:40:00", 3.67, 3.67],
    ["16:36:00", 7.6000000000000005, 7.6],
  ])("rounds 09:00 to %s, which Connecteam calls %d h, to %d h", (endTime, amount, sent) => {
    expect(check({ endTime, duration: hours(amount) })).toMatchObject({ leave: { hours: sent } });
  });

  it.each([
    ["on the day clocks go forward, after the change", "2026-10-04", "09:00:00", "13:00:00"],
    ["on the day clocks go back, after the change", "2027-04-04", "09:00:00", "13:00:00"],
  ])("can be %s", (_, date, startTime, endTime) => {
    expect(check({ startDate: date, endDate: date, startTime, endTime })).toMatchObject({
      outcome: "ok",
    });
  });
});

it.each(["pending", "denied"] as const)("ignores a %s request", (status) => {
  expect(check({ status, duration: null })).toEqual({ outcome: "ignore" });
});

describe("a request that's skipped", () => {
  it.each<[string, Partial<LeaveRequest>]>([
    ["unmapped", { policyTypeId: "type-since-deleted" }],
    ["all_day", { isAllDay: true, startTime: "00:00:00", endTime: "23:59:59" }],
    ["more_than_one_date", { endDate: "2027-01-21" }],
    ["more_than_one_date", { startTime: "22:00:00", endTime: "02:00:00", endDate: "2027-01-21" }],
  ])("%s: %j", (reason, changes) => {
    expect(check(changes)).toEqual({ outcome: "skip", reason });
  });
});

describe("a request that's held", () => {
  it.each<[string, Partial<LeaveRequest>]>([
    ["no_times", { startTime: null }],
    ["no_times", { endTime: null }],
    ["no_times", { endTime: "24:00:00" }],
    ["no_times", { startDate: "2027-02-30", endDate: "2027-02-30" }],
    ["end_not_after_start", { endTime: "09:00:00" }],
    ["end_not_after_start", { startTime: "22:00:00", endTime: "02:00:00" }],
    ["no_timezone", { timezone: null }],
    ["no_timezone", { timezone: "Not/AZone" }],
    ["no_hours", { duration: null }],
    ["no_hours", { endTime: "09:00:10", duration: hours(0) }],
    ["duration_not_in_hours", { duration: { units: "days", amount: 0.5 } }],
    ["hours_differ", { duration: hours(3.99) }],
    ["hours_differ", { duration: hours(4.01) }],
  ])("%s: %j", (reason, changes) => {
    expect(check(changes)).toMatchObject({ outcome: "hold", hold: { reason } });
  });

  it("carries both figures when the hours differ", () => {
    expect(check({ duration: hours(3.996666) })).toMatchObject({ outcome: "ok" });
    expect(check({ duration: hours(7.6000001) })).toMatchObject({
      hold: { figures: { date: "2027-01-20", clockHours: 4, connecteamHours: 7.6 } },
    });
  });

  // Melbourne: 02:00 becomes 03:00 on 4 October 2026, and 03:00 becomes 02:00 on 4 April 2027.
  it.each([
    ["goes over the change forward", "2026-10-04", "01:00:00", "05:00:00"],
    ["starts at a time that doesn't exist", "2026-10-04", "02:30:00", "06:30:00"],
    ["goes over the change back", "2027-04-04", "01:00:00", "05:00:00"],
    ["starts at a time that happens twice", "2027-04-04", "02:30:00", "06:30:00"],
  ])("clock_change: it %s", (_, date, startTime, endTime) => {
    expect(check({ startDate: date, endDate: date, startTime, endTime })).toMatchObject({
      outcome: "hold",
      hold: { reason: "clock_change" },
    });
  });
});
