import type { LeaveRequest } from "./connecteam/types.ts";
import type { LeaveTypePair } from "./leave-type-mapping.ts";

/** Leave that can go to EH: the details the Claim keeps and the create sends. */
export interface LeaveToSend {
  requestId: string;
  round: number;
  connecteamUserId: number;
  policyTypeId: string;
  leaveCategoryId: number;
  /** `YYYY-MM-DD`, inclusive. */
  startDate: string;
  endDate: string;
  /** `HH:MM:SS`, in `timezone`. */
  startTime: string;
  endTime: string;
  timezone: string;
  /** To 0.01. */
  hours: number;
}

/** Why an approved request can't be sent, from the request alone. */
export type RequestProblem =
  /** Unmapped leave. */
  | "unmapped"
  /** Not synced until #14. */
  | "all_day"
  | "more_than_one_date"
  | "no_times"
  | "end_not_after_start"
  | "no_timezone"
  /** The clocks change during it, or its times happen twice or never that day. */
  | "clock_change"
  | "no_hours"
  | "duration_not_in_hours"
  /** It failed the Hours check. */
  | "hours_differ";

export type RequestCheck =
  /** It isn't approved. */
  | { outcome: "ignore" }
  | { outcome: "skip"; reason: RequestProblem }
  | { outcome: "ok"; leave: LeaveToSend };

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/**
 * Checks one Leave request without looking anything up. Only approved part-day
 * leave on one date passes, when its times and Connecteam's own hours agree
 * (ADR-0004). Anything unclear is skipped.
 */
export function checkRequest(request: LeaveRequest, mapping: LeaveTypePair[]): RequestCheck {
  if (request.status !== "approved") return { outcome: "ignore" };
  const skip = (reason: RequestProblem): RequestCheck => ({ outcome: "skip", reason });

  const pair = mapping.find(({ policyTypeId }) => policyTypeId === request.policyTypeId);
  if (!pair) return skip("unmapped");
  if (request.isAllDay) return skip("all_day");

  const { startDate, endDate, startTime, endTime, timezone, duration } = request;
  if (startDate !== endDate) return skip("more_than_one_date");
  const start = clockTime(startDate, startTime);
  const end = clockTime(endDate, endTime);
  if (startTime === null || endTime === null || start === null || end === null)
    return skip("no_times");
  if (end <= start) return skip("end_not_after_start");

  if (timezone === null || !isTimezone(timezone)) return skip("no_timezone");
  const offset = onlyOffset(start, timezone);
  if (offset === null || offset !== onlyOffset(end, timezone)) return skip("clock_change");

  if (!duration) return skip("no_hours");
  if (duration.units !== "hours") return skip("duration_not_in_hours");
  // Whole hundredths of an hour, so 3.3333 and 3.33 agree and nothing is lost to binary fractions.
  const hundredths = Math.round((end - start) / 36_000);
  if (hundredths !== Math.round(duration.amount * 100)) return skip("hours_differ");
  if (hundredths <= 0) return skip("no_hours");

  return {
    outcome: "ok",
    leave: {
      requestId: request.id,
      round: 1, // Later Rounds come with #11.
      connecteamUserId: request.userId,
      policyTypeId: pair.policyTypeId,
      leaveCategoryId: pair.leaveCategoryId,
      startDate,
      endDate,
      startTime,
      endTime,
      timezone,
      hours: hundredths / 100,
    },
  };
}

/** What a wall clock shows, in ms as if it were UTC. Null for a date or time that isn't real. */
function clockTime(date: string, time: string | null): number | null {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d\d:\d\d:\d\d$/.test(time ?? "")) return null;
  const ms = Date.parse(`${date}T${time}Z`);
  // Date.parse may roll 30 February or 24:00 over to the next day.
  return !Number.isNaN(ms) && new Date(ms).toISOString() === `${date}T${time}.000Z` ? ms : null;
}

function isTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/**
 * How far the zone is ahead of UTC when its clocks show this time, in ms. Null
 * when they show it twice or skip it that day.
 */
function onlyOffset(clock: number, timezone: string): number | null {
  const nearby = new Set([
    offsetAt(clock - DAY_MS, timezone),
    offsetAt(clock, timezone),
    offsetAt(clock + DAY_MS, timezone),
  ]);
  const [offset, ...others] = [...nearby].filter(
    (offset) => offsetAt(clock - offset, timezone) === offset,
  );
  return offset === undefined || others.length > 0 ? null : offset;
}

function offsetAt(instant: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "longOffset" })
    .formatToParts(instant)
    .find((part) => part.type === "timeZoneName")?.value;
  const [, sign, hours, minutes] = /^GMT(?:([+-])(\d\d):(\d\d))?/.exec(parts ?? "") ?? [];
  const size = (Number(hours ?? 0) * 60 + Number(minutes ?? 0)) * MINUTE_MS;
  return sign === "-" ? -size : size;
}
