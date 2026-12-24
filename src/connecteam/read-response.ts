/** Turns Connecteam's JSON into our types. Each function throws on a shape it doesn't expect. */
import { boolean, list, number, object, oneOf, orNull, string } from "../read-fields.ts";
import type {
  Balance,
  CustomField,
  CustomFieldDefinition,
  LeaveRequest,
  Policy,
  PolicyType,
  User,
} from "./types.ts";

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

export function readCustomFieldDefinition(value: unknown): CustomFieldDefinition {
  const from = object(value, "customField");
  return { id: number(from, "id"), name: string(from, "name"), type: string(from, "type") };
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
    status: oneOf(from, "status", ["approved", "pending", "denied"]),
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
