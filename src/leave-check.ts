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

/** Why an approved request isn't leave the sync sends, from the request alone. */
export type NotSynced =
  /** Unmapped leave. */
  | "unmapped"
  /** Not synced until #14. */
  | "all_day"
  | "more_than_one_date";

/** Why the Hours check can't pass, from the request alone: a person must fix it. */
export type HoursProblem =
  | "no_times"
  | "end_not_after_start"
  | "no_timezone"
  /** The clocks change during it, or its times happen twice or never that day. */
  | "clock_change"
  | "no_hours"
  | "duration_not_in_hours"
  /** It failed the Hours check. */
  | "hours_differ";

/** The hours, dates and IDs behind a hold, for the person who fixes it. */
export type Figures = Record<string, unknown>;

export type RequestCheck =
  /** It isn't approved. */
  | { outcome: "ignore" }
  | { outcome: "skip"; reason: NotSynced }
  | { outcome: "hold"; hold: { reason: HoursProblem; figures: Figures } }
  | { outcome: "ok"; leave: LeaveToSend };

/** Later Rounds come with #11. */
export const FIRST_ROUND = 1;

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/**
 * Checks one Leave request without looking anything up. Only approved part-day
 * leave on one date passes, when its times and Connecteam's own hours agree
 * (ADR-0004). Leave the sync doesn't handle is skipped; anything unclear is held.
 */
export function checkRequest(request: LeaveRequest, mapping: LeaveTypePair[]): RequestCheck {
  if (request.status !== "approved") return { outcome: "ignore" };
  const skip = (reason: NotSynced): RequestCheck => ({ outcome: "skip", reason });
  const hold = (reason: HoursProblem, figures: Figures = {}): RequestCheck => ({
    outcome: "hold",
    hold: { reason, figures: { date: request.startDate, ...figures } },
  });

  const pair = mapping.find(({ policyTypeId }) => policyTypeId === request.policyTypeId);
  if (!pair) return skip("unmapped");
  if (request.isAllDay) return skip("all_day");

  const { startDate, endDate, startTime, endTime, timezone, duration } = request;
  if (startDate !== endDate) return skip("more_than_one_date");
  const start = clockTime(startDate, startTime);
  const end = clockTime(endDate, endTime);
  if (startTime === null || endTime === null || start === null || end === null)
    return hold("no_times");
  if (end <= start) return hold("end_not_after_start");

  if (timezone === null || !isTimezone(timezone)) return hold("no_timezone");
  const offset = onlyOffset(start, timezone);
  if (offset === null || offset !== onlyOffset(end, timezone)) return hold("clock_change");

  if (!duration) return hold("no_hours");
  if (duration.units !== "hours") return hold("duration_not_in_hours", { unit: duration.units });
  // Whole hundredths of an hour, so 3.3333 and 3.33 agree and nothing is lost to binary fractions.
  const hundredths = Math.round((end - start) / 36_000);
  if (hundredths !== Math.round(duration.amount * 100))
    return hold("hours_differ", {
      clockHours: hundredths / 100,
      connecteamHours: Math.round(duration.amount * 100) / 100,
    });
  if (hundredths <= 0) return hold("no_hours");

  return {
    outcome: "ok",
    leave: {
      requestId: request.id,
      round: FIRST_ROUND,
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
