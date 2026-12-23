/**
 * Turns Connecteam's JSON into our types. Each function throws on a shape it
 * doesn't expect, naming the field but never its value, which could be personal.
 */
import type {
  Balance,
  CustomField,
  LeaveRequest,
  LeaveRequestStatus,
  Policy,
  PolicyType,
  User,
} from "./types.ts";

type Fields = Record<string, unknown>;

const STATUSES: readonly string[] = [
  "approved",
  "pending",
  "denied",
] satisfies LeaveRequestStatus[];

export function readUser(value: unknown): User {
  const from = object(value, "user");
  return {
    userId: number(from, "userId"),
    firstName: string(from, "firstName"),
    lastName: string(from, "lastName"),
    isArchived: boolean(from, "isArchived"),
    customFields: list(from, "customFields").map(readCustomField),
  };
}

function readCustomField(value: unknown): CustomField {
  const from = object(value, "customField");
  return {
    customFieldId: number(from, "customFieldId"),
    name: string(from, "name"),
    type: string(from, "type"),
    value: from.value,
  };
}

export function readPolicyType(value: unknown): PolicyType {
  const from = object(value, "policyType");
  return {
    id: string(from, "id"),
    name: string(from, "name"),
    policies: list(from, "policies").map(readPolicy),
  };
}

function readPolicy(value: unknown): Policy {
  const from = object(value, "policy");
  return {
    id: string(from, "id"),
    name: string(from, "name"),
    unit: string(from, "unit"),
    accrualType: string(from, "accrualType"),
  };
}

export function readBalance(value: unknown): Balance {
  const from = object(value, "balance");
  return {
    userId: number(from, "userId"),
    policyId: string(from, "policyId"),
    units: string(from, "units"),
    balance: number(from, "balance"),
  };
}

export function readLeaveRequest(value: unknown): LeaveRequest {
  const from = object(value, "request");
  const duration = from.duration == null ? null : object(from.duration, "duration");
  return {
    id: string(from, "id"),
    userId: number(from, "userId"),
    policyTypeId: string(from, "policyTypeId"),
    status: status(from),
    isAllDay: boolean(from, "isAllDay"),
    startDate: string(from, "startDate"),
    endDate: string(from, "endDate"),
    startTime: orNull(from, "startTime", string),
    endTime: orNull(from, "endTime", string),
    timezone: orNull(from, "timezone", string),
    duration: duration && { units: string(duration, "units"), amount: number(duration, "amount") },
    createdAt: number(from, "createdAt"),
    replyingManagerId: orNull(from, "replyingManagerId", number),
  };
}

function status(from: Fields): LeaveRequestStatus {
  const value = string(from, "status");
  if (!STATUSES.includes(value)) throw unexpected("status");
  return value as LeaveRequestStatus;
}

export function object(value: unknown, name: string): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw unexpected(name);
  return value as Fields;
}

export function list(from: Fields, name: string): unknown[] {
  const value = from[name];
  if (!Array.isArray(value)) throw unexpected(name);
  return value;
}

export function number(from: Fields, name: string): number {
  const value = from[name];
  if (typeof value !== "number") throw unexpected(name);
  return value;
}

function string(from: Fields, name: string): string {
  const value = from[name];
  if (typeof value !== "string") throw unexpected(name);
  return value;
}

function boolean(from: Fields, name: string): boolean {
  const value = from[name];
  if (typeof value !== "boolean") throw unexpected(name);
  return value;
}

/** Connecteam leaves some empty fields out and sends others as null. Both mean null here. */
function orNull<T>(from: Fields, name: string, read: (from: Fields, name: string) => T): T | null {
  return from[name] == null ? null : read(from, name);
}

function unexpected(name: string): Error {
  return new Error(`unexpected response: ${name}`);
}
