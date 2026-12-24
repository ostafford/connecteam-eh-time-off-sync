import { describe, expect, it } from "vitest";
import type { User } from "../../src/connecteam/types.ts";
import type { Employee } from "../../src/eh/types.ts";
import { matchEmployees } from "../../src/employee-matching.ts";
import type { PayrollIdSource } from "../../src/payroll-id-source.ts";

// Everyone here is made up.
const user = (userId: number, more: Partial<User> = {}): User => ({
  userId,
  firstName: "Test",
  lastName: "Example",
  isArchived: false,
  customFields: [],
  ...more,
});
const employee = (id: number, externalId: string | null, more = {}): Employee => ({
  id,
  externalId,
  firstName: "Test",
  surname: "Example",
  status: "Active",
  endDate: null,
  ...more,
});
/** A user with this value in the chosen field, or without the field when there's no value. */
const withField = (userId: number, value?: unknown, more: Partial<User> = {}) => {
  const other = { customFieldId: 99002, name: "Other field", type: "str", value: "E-9" };
  const chosen = { customFieldId: 99001, name: "Payroll number", type: "str", value };
  return user(userId, { customFields: value === undefined ? [other] : [other, chosen], ...more });
};
const BY_FIELD = { from: "custom-field", customFieldId: 99001 } as const;
const BY_USER_ID = { from: "ct-user-id" } as const;

/** Runs the matching, and gives each person's result without repeating the person. */
function match(users: User[], employees: Employee[], source: PayrollIdSource = BY_USER_ID) {
  const result = matchEmployees(users, employees, source);
  if (result.outcome !== "ok") throw new Error(`unusable: ${result.reason}`);
  return Object.fromEntries(
    [...result.people].map(([userId, { user: _, ...rest }]) => [userId, rest]),
  );
}

describe("matching on the CT User ID", () => {
  it("pairs a user with the EH employee whose External ID is their CT User ID", () => {
    const [one, two] = [user(1001), user(1002)];
    const [first, second] = [employee(501, "1002"), employee(502, "1001")];
    expect(matchEmployees([one, two], [first, second], BY_USER_ID)).toEqual({
      outcome: "ok",
      people: new Map([
        [1001, { outcome: "matched", user: one, employee: second }],
        [1002, { outcome: "matched", user: two, employee: first }],
      ]),
    });
  });
});

describe("an Unmatched employee", () => {
  it("has a Payroll ID that no EH employee has", () => {
    expect(match([user(1001)], [employee(501, "9999")])).toEqual({
      1001: { outcome: "unmatched", reason: "no_employee", payrollId: "1001" },
    });
  });

  it("shares their Payroll ID with nobody here, but two EH employees have it", () => {
    const both = [employee(501, "1001"), employee(502, "1001")];
    expect(match([user(1001), user(1002)], [...both, employee(503, "1002")])).toMatchObject({
      1001: { outcome: "unmatched", reason: "shared_in_eh", payrollId: "1001", employees: both },
      1002: { outcome: "matched" },
    });
  });

  // One record has ended, but the ID may have been typed on the wrong person's record.
  it("includes someone rehired whose old EH record still has their External ID", () => {
    const old = employee(501, "1001", { status: "Terminated", endDate: "2026-03-31" });
    expect(match([user(1001)], [old, employee(502, "1001")])).toMatchObject({
      1001: { outcome: "unmatched", reason: "shared_in_eh" },
    });
  });
});

it.each([
  ["Terminated with a past end date", { status: "Terminated", endDate: "2026-03-31" }],
  ["Terminated with a future end date", { status: "Terminated", endDate: "2099-01-29" }],
  ["Incomplete", { status: "Incomplete" }],
])("matches an EH employee who is %s, and leaves the end date to the caller", (_, more) => {
  const one = employee(501, "1001", more);
  expect(match([user(1001)], [one])).toEqual({ 1001: { outcome: "matched", employee: one } });
});

it("leaves archived users out: not matched, and not an Unmatched employee", () => {
  const users = [user(1001, { isArchived: true }), user(1002, { isArchived: true }), user(1003)];
  expect(match(users, [employee(501, "1001"), employee(503, "1003")])).toMatchObject({
    1001: { outcome: "archived" },
    1002: { outcome: "archived" },
    1003: { outcome: "matched" },
  });
});

describe("matching on a Connecteam field", () => {
  it("uses the chosen field's value, and neither the CT User ID nor another field", () => {
    const employees = [employee(501, "1001"), employee(502, "E-1"), employee(503, "E-9")];
    expect(match([withField(1001, "E-1")], employees, BY_FIELD)).toMatchObject({
      1001: { outcome: "matched", employee: { id: 502 } },
    });
  });

  it.each([
    ["missing from their profile", undefined],
    ["empty", ""],
    ["only spaces", "  "],
    ["null", null],
  ])("doesn't fall back to the CT User ID when the field is %s", (_, value) => {
    const users = [withField(1001, value), withField(1002, "E-2")];
    const employees = [employee(501, "1001"), employee(502, "E-2")];
    expect(match(users, employees, BY_FIELD)).toMatchObject({
      1001: { outcome: "unmatched", reason: "payroll_id_blank" },
      1002: { outcome: "matched" },
    });
  });

  it("never matches a blank Payroll ID to a blank External ID, or counts blanks as shared", () => {
    const users = [withField(1001, ""), withField(1002), withField(1003, "E-3")];
    const employees = [employee(501, null), employee(502, ""), employee(503, " ")];
    expect(match(users, employees, BY_FIELD)).toMatchObject({
      1001: { reason: "payroll_id_blank" },
      1002: { reason: "payroll_id_blank" },
      1003: { reason: "no_employee" },
    });
  });

  it("matches neither of two users with one Payroll ID, and names the other", () => {
    const users = [withField(1001, "E-1"), withField(1002, "e-1 "), withField(1003, "E-3")];
    const employees = [employee(501, "E-1"), employee(503, "E-3")];
    expect(match(users, employees, BY_FIELD)).toMatchObject({
      1001: { reason: "shared_in_connecteam", payrollId: "E-1", otherUserIds: [1002] },
      1002: { reason: "shared_in_connecteam", payrollId: "e-1", otherUserIds: [1001] },
      1003: { outcome: "matched" },
    });
  });

  it("reports the Connecteam duplicate first when EH has one too", () => {
    const users = [withField(1001, "E-1"), withField(1002, "E-1")];
    const employees = [employee(501, "E-1"), employee(502, "E-1")];
    expect(match(users, employees, BY_FIELD)).toMatchObject({
      1001: { reason: "shared_in_connecteam" },
      1002: { reason: "shared_in_connecteam" },
    });
  });

  it("isn't blocked by an archived user with the same Payroll ID", () => {
    const users = [withField(1001, "E-1", { isArchived: true }), withField(1002, "E-1")];
    expect(match(users, [employee(501, "E-1")], BY_FIELD)).toMatchObject({
      1001: { outcome: "archived" },
      1002: { outcome: "matched" },
    });
  });
});

describe("comparing two IDs", () => {
  const outcome = (inConnecteam: string, inEh: string) =>
    match([withField(1001, inConnecteam)], [employee(501, inEh)], BY_FIELD)[1001]?.outcome;

  it.each([
    ["capital letters", "ab-1", "AB-1"],
    ["a space after it in EH", "E-1", "E-1 "],
    ["a space before it in EH", "E-1", " E-1"],
    ["spaces around it in Connecteam", " E-1 ", "E-1"],
  ])("ignores %s", (_, inConnecteam, inEh) => {
    expect(outcome(inConnecteam, inEh)).toBe("matched");
  });

  it.each([
    ["leading zeros", "0123", "123"],
    ["a space inside it", "E 1", "E1"],
    ["punctuation", "E-1", "E1"],
  ])("counts %s", (_, inConnecteam, inEh) => {
    expect(outcome(inConnecteam, inEh)).toBe("unmatched");
  });

  it("treats two EH employees whose IDs differ only in what's ignored as a duplicate", () => {
    const employees = [employee(501, "ab1"), employee(502, " AB1")];
    expect(match([withField(1001, "ab1")], employees, BY_FIELD)).toMatchObject({
      1001: { reason: "shared_in_eh" },
    });
  });
});

describe("lists that can't be trusted: nobody is judged", () => {
  const people = [employee(501, "1001")];

  it.each([
    ["no users", [], people, BY_USER_ID, "no_users"],
    ["no EH employees", [user(1001)], [], BY_USER_ID, "no_employees"],
    [
      "the chosen field on no active user",
      [withField(1001), withField(1002, "E-1", { isArchived: true })],
      people,
      BY_FIELD,
      "field_not_found",
    ],
    [
      "the chosen field blank for everyone",
      [withField(1001, "")],
      people,
      BY_FIELD,
      "field_not_found",
    ],
    ["a number in the chosen field", [withField(1001, 7)], people, BY_FIELD, "field_not_text"],
  ] as [string, User[], Employee[], PayrollIdSource, string][])(
    "%s",
    (_, users, employees, source, reason) => {
      expect(matchEmployees(users, employees, source)).toEqual({ outcome: "unusable", reason });
    },
  );

  it("a chosen field that isn't a text field, even when its value looks like text", () => {
    const customFields = [
      { customFieldId: 99001, name: "Start date", type: "date", value: "01/01/2026" },
    ];
    expect(matchEmployees([user(1001, { customFields })], people, BY_FIELD)).toEqual({
      outcome: "unusable",
      reason: "field_not_text",
    });
  });

  it("but doesn't look for the chosen field when every user is archived", () => {
    const archived = withField(1001, undefined, { isArchived: true });
    expect(match([archived], people, BY_FIELD)).toEqual({ 1001: { outcome: "archived" } });
  });

  it("but judges a business whose employees have no External IDs yet", () => {
    expect(match([user(1001)], [employee(501, null)])).toMatchObject({
      1001: { reason: "no_employee" },
    });
  });
});
