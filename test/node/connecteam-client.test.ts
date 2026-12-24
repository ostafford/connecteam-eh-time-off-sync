import { describe, expect, it } from "vitest";
import { ConnecteamClient } from "../../src/connecteam/client.ts";
import { pollWindow } from "../../src/connecteam/poll-window.ts";
import { json } from "./fake-api.ts";
import { fakeAllowance, fakeConnecteam, recorded } from "./fake-connecteam.ts";

function clientFor(connecteam: { fetch: typeof fetch }) {
  return new ConnecteamClient({
    apiKey: "test-key",
    work: "leave",
    allowance: fakeAllowance(),
    fetch: connecteam.fetch,
  });
}

const WINDOW = { startDate: "2026-11-12", endDate: "2027-11-07" };

/** Requests numbered from `from` to `to`, in the recorded shape. */
function requests(from: number, to: number) {
  const [example] = recorded("requests").data.requests;
  return Array.from({ length: to - from + 1 }, (_, i) => ({ ...example, id: `r${from + i}` }));
}
function requestsPage(rows: unknown[], total: number) {
  return json({ data: { requests: rows }, paging: { offset: 0, total } });
}

describe("listing Leave requests", () => {
  it("asks for all three statuses in the window, with the API key", async () => {
    const connecteam = fakeConnecteam(json(recorded("requests")));
    await clientFor(connecteam).listLeaveRequests(WINDOW);

    const [call] = connecteam.sent;
    expect(call?.method).toBe("GET");
    expect(call?.path).toBe("https://api.connecteam.com/time-off/v1/requests");
    expect(call?.headers.get("x-api-key")).toBe("test-key");
    expect(call?.query.get("startDate")).toBe("2026-11-12");
    expect(call?.query.get("endDate")).toBe("2027-11-07");
    expect(call?.query.getAll("statuses").sort()).toEqual(["approved", "denied", "pending"]);
    expect(call?.query.has("userIds")).toBe(false);
  });

  it("reads an approved request, without its notes", async () => {
    const result = await clientFor(fakeConnecteam(json(recorded("requests")))).listLeaveRequests(
      WINDOW,
    );
    expect(result.outcome === "ok" && result.data[0]).toEqual({
      id: "request-1",
      userId: 1001,
      policyTypeId: "policy-type-2",
      status: "approved",
      isAllDay: false,
      startDate: "2027-02-01",
      endDate: "2027-02-01",
      startTime: "09:00:00",
      endTime: "10:00:00",
      timezone: "Australia/Melbourne",
      duration: { units: "hours", amount: 1 },
      createdAt: 1798000000,
      replyingManagerId: 1001,
    });
  });

  it("gives a denied request a null duration, even when its policy type was deleted", async () => {
    const result = await clientFor(fakeConnecteam(json(recorded("requests")))).listLeaveRequests(
      WINDOW,
    );
    expect(result.outcome === "ok" && result.data[3]).toMatchObject({
      policyTypeId: "policy-type-deleted",
      status: "denied",
      duration: null,
    });
  });

  // Made up: the demo account has no pending request to record.
  it("reads a pending request nobody has answered, and an explicit null duration", async () => {
    const { replyingManagerId: _, ...unanswered } = requests(1, 1)[0];
    const connecteam = fakeConnecteam(
      requestsPage([{ ...unanswered, status: "pending", duration: null }], 1),
    );
    const result = await clientFor(connecteam).listLeaveRequests(WINDOW);
    expect(result).toMatchObject({
      outcome: "ok",
      data: [{ status: "pending", duration: null, replyingManagerId: null }],
    });
  });

  it("asks about one employee when told to", async () => {
    const connecteam = fakeConnecteam(json(recorded("requests")));
    await clientFor(connecteam).listLeaveRequests({ ...WINDOW, userId: 1001 });
    expect(connecteam.sent[0]?.query.getAll("userIds")).toEqual(["1001"]);
  });

  // Pages overlap by 10 rows, because requests that start on the same day swap places.
  it("follows every page", async () => {
    const connecteam = fakeConnecteam(
      requestsPage(requests(1, 100), 201),
      requestsPage(requests(91, 190), 201),
      requestsPage(requests(181, 201), 201),
    );
    const result = await clientFor(connecteam).listLeaveRequests(WINDOW);
    expect(result.outcome === "ok" && result.data.map((r) => r.id)).toEqual(
      Array.from({ length: 201 }, (_, i) => `r${i + 1}`),
    );
    expect(connecteam.sent.map((c) => [c.query.get("limit"), c.query.get("offset")])).toEqual([
      ["100", "0"],
      ["100", "90"],
      ["100", "180"],
    ]);
  });

  it("isn't put off by two requests swapping places across a page break", async () => {
    const swapped = [
      ...requests(91, 99),
      ...requests(101, 101),
      ...requests(100, 100),
      ...requests(102, 150),
    ];
    const connecteam = fakeConnecteam(
      requestsPage(requests(1, 100), 150),
      requestsPage(swapped, 150),
    );
    const result = await clientFor(connecteam).listLeaveRequests(WINDOW);
    expect(result.outcome === "ok" && new Set(result.data.map((r) => r.id)).size).toBe(150);
    expect(result.outcome === "ok" && result.data).toHaveLength(150);
  });

  it("returns an empty list when there are none", async () => {
    const result = await clientFor(fakeConnecteam(requestsPage([], 0))).listLeaveRequests(WINDOW);
    expect(result).toEqual({ outcome: "ok", data: [] });
  });

  it("fails the whole list when a later page fails", async () => {
    const connecteam = fakeConnecteam(requestsPage(requests(1, 100), 150), json({}, 403));
    const result = await clientFor(connecteam).listLeaveRequests(WINDOW);
    expect(result).toMatchObject({ outcome: "error", status: 403 });
    expect(result).not.toHaveProperty("data");
  });

  it.each([
    ["one joins a page already read", requestsPage(requests(90, 150), 151)],
    ["one leaves", requestsPage(requests(92, 150), 149)],
    ["one leaves and another joins", requestsPage(requests(92, 151), 150)],
    ["a page comes back short", requestsPage(requests(91, 140), 150)],
    ["a page comes back empty", requestsPage([], 150)],
  ])("reads the list again when %s between pages", async (_, secondPage) => {
    const connecteam = fakeConnecteam(
      requestsPage(requests(1, 100), 150),
      secondPage,
      requestsPage(requests(1, 100), 150),
      requestsPage(requests(91, 150), 150),
    );
    const result = await clientFor(connecteam).listLeaveRequests(WINDOW);
    expect(result.outcome === "ok" && result.data).toHaveLength(150);
  });

  it("fails the whole list when it keeps changing", async () => {
    const pages = () => [requestsPage(requests(1, 100), 150), requestsPage(requests(92, 151), 150)];
    const connecteam = fakeConnecteam(...pages(), ...pages(), ...pages());
    const result = await clientFor(connecteam).listLeaveRequests(WINDOW);
    expect(result).toMatchObject({ outcome: "retryable", reason: "list_changed" });
    expect(connecteam.sent).toHaveLength(6);
  });

  it.each([
    ["a status it doesn't know", [{ ...requests(1, 1)[0], status: "cancelled" }], 1],
    ["a missing field", [{ ...requests(1, 1)[0], userId: undefined }], 1],
    ["no total", requests(1, 1), undefined],
  ])("is an error on %s, and doesn't repeat what the response held", async (_, rows, total) => {
    const result = await clientFor(
      fakeConnecteam(requestsPage(rows, total as number)),
    ).listLeaveRequests(WINDOW);
    expect(result).toMatchObject({ outcome: "error", status: 200 });
    expect(JSON.stringify(result)).not.toMatch(/cancelled|made-up/);
  });
});

describe("the poll window", () => {
  it("runs from 60 days back to 300 ahead, inside Connecteam's 365-day limit", () => {
    expect(pollWindow("2027-01-11")).toEqual(WINDOW);
  });
});

describe("listing users", () => {
  it("includes archived users, without their contact details", async () => {
    const connecteam = fakeConnecteam(json(recorded("users")));
    const result = await clientFor(connecteam).listUsers();

    expect(connecteam.sent[0]?.path).toBe("https://api.connecteam.com/users/v1/users");
    expect(connecteam.sent[0]?.query.get("userStatus")).toBe("all");
    expect(connecteam.sent[0]?.query.get("limit")).toBe("500");
    if (result.outcome !== "ok") throw new Error(result.detail);
    expect(result.data).toHaveLength(2);
    expect(result.data[0]?.customFields[0]).toEqual({
      customFieldId: 99001,
      name: "Example field 1",
      type: "str",
      value: "EXAMPLE-1",
    });
    expect(result.data[1]).toEqual({
      userId: 1004,
      firstName: "Archived",
      lastName: "Example",
      isArchived: true,
      customFields: [],
    });
  });
});

describe("listing policy types", () => {
  it("reads each policy's unit and accrual", async () => {
    const connecteam = fakeConnecteam(json(recorded("policy-types")));
    const result = await clientFor(connecteam).listPolicyTypes();
    expect(connecteam.sent[0]?.path).toBe("https://api.connecteam.com/time-off/v1/policy-types");
    expect(result.outcome === "ok" && result.data).toHaveLength(4);
    expect(result.outcome === "ok" && result.data[3]).toEqual({
      id: "policy-type-4",
      name: "Leave type 4",
      policies: [{ id: "policy-5", name: "Policy 5", unit: "days", accrualType: "fixed" }],
    });
  });
});

describe("balances", () => {
  const PATH = "https://api.connecteam.com/time-off/v1/policy-types/policy-type-1/balances";
  const rows = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      userId: from + i,
      units: "hours",
      balance: 1,
      policyId: "p",
    }));

  it("lists the named employees' balances", async () => {
    const connecteam = fakeConnecteam(json(recorded("balances")));
    const result = await clientFor(connecteam).listBalances("policy-type-1", [1001, 1003]);
    expect(connecteam.sent[0]?.path).toBe(PATH);
    expect(connecteam.sent[0]?.query.getAll("userIds")).toEqual(["1001", "1003"]);
    expect(result).toEqual({
      outcome: "ok",
      data: [
        { userId: 1001, policyId: "policy-2", units: "hours", balance: 38.5 },
        { userId: 1003, policyId: "policy-1", units: "hours", balance: 0 },
      ],
    });
  });

  // One page each: Connecteam's balance pages come in no fixed order, and give no total.
  it("asks for 100 employees at a time", async () => {
    const connecteam = fakeConnecteam(
      json({ data: { balances: rows(1, 100) } }),
      json({ data: { balances: rows(101, 20) } }),
    );
    const everyone = Array.from({ length: 120 }, (_, i) => i + 1);
    const result = await clientFor(connecteam).listBalances("policy-type-1", everyone);
    expect(result.outcome === "ok" && result.data.map((b) => b.userId)).toEqual(everyone);
    expect(connecteam.sent.map((c) => c.query.getAll("userIds").length)).toEqual([100, 20]);
    expect(connecteam.sent.map((c) => c.query.get("limit"))).toEqual(["100", "100"]);
  });

  it("fails whole when a later 100 fail", async () => {
    const connecteam = fakeConnecteam(json({ data: { balances: rows(1, 100) } }), json({}, 403));
    const everyone = Array.from({ length: 120 }, (_, i) => i + 1);
    const result = await clientFor(connecteam).listBalances("policy-type-1", everyone);
    expect(result).toMatchObject({ outcome: "error", status: 403 });
  });

  it("asks nothing for nobody, because Connecteam would answer with everybody", async () => {
    const connecteam = fakeConnecteam();
    expect(await clientFor(connecteam).listBalances("policy-type-1", [])).toEqual({
      outcome: "ok",
      data: [],
    });
    expect(connecteam.sent).toEqual([]);
  });

  it("is an error when the policy type was deleted", async () => {
    const connecteam = fakeConnecteam(json(recorded("policy-type-not-found"), 404));
    const result = await clientFor(connecteam).listBalances("policy-type-deleted", [1001]);
    expect(result).toEqual({
      outcome: "error",
      status: 404,
      detail: '{"detail":"policy type not found"}',
    });
  });

  // From the docs' example response; no live write was made for it.
  it("sets one, and returns what Connecteam saved", async () => {
    const connecteam = fakeConnecteam(
      json({ data: { balance: { userId: 1001, units: "hours", balance: 20, policyId: "p" } } }),
    );
    const result = await clientFor(connecteam).setBalance("policy-type-1", 1001, 20);
    expect(connecteam.sent[0]).toMatchObject({
      method: "PUT",
      path: `${PATH}/1001`,
      body: { balance: 20 },
    });
    expect(connecteam.sent[0]?.headers.get("content-type")).toBe("application/json");
    expect(result).toEqual({
      outcome: "ok",
      data: { userId: 1001, units: "hours", balance: 20, policyId: "p" },
    });
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY])("refuses to send %s", async (balance) => {
    const connecteam = fakeConnecteam();
    const result = await clientFor(connecteam).setBalance("policy-type-1", 1001, balance);
    expect(result).toMatchObject({ outcome: "error", status: null });
    expect(connecteam.sent).toEqual([]);
  });
});

describe("listing custom fields", () => {
  const fields = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => ({
      id: from + i,
      name: `Field ${from + i}`,
      type: "str",
    }));
  const page = (customFields: unknown[]) => json({ data: { customFields }, paging: { offset: 0 } });

  it("reads each field's ID, name and type", async () => {
    const connecteam = fakeConnecteam(json(recorded("custom-fields")), page([]));
    expect(await clientFor(connecteam).listCustomFields()).toEqual({
      outcome: "ok",
      data: [
        { id: 99001, name: "Example field 1", type: "str" },
        { id: 99002, name: "Example field 2", type: "date" },
        { id: 99005, name: "Example field 5", type: "dropdown" },
      ],
    });
    expect(connecteam.sent[0]?.path).toBe("https://api.connecteam.com/users/v1/custom-fields");
  });

  // Connecteam gives no total, so a short page could be its own limit, not the end.
  it("reads until a page brings nothing new, even when a page is short", async () => {
    const connecteam = fakeConnecteam(
      page(fields(1, 50)),
      page(fields(51, 100)),
      page(fields(100, 130)),
      page([]),
    );
    const result = await clientFor(connecteam).listCustomFields();
    expect(result.outcome === "ok" && result.data.map((field) => field.id)).toEqual(
      Array.from({ length: 130 }, (_, i) => i + 1),
    );
    expect(connecteam.sent.map((c) => [c.query.get("limit"), c.query.get("offset")])).toEqual([
      ["100", "0"],
      ["100", "50"],
      ["100", "100"],
      ["100", "130"],
    ]);
  });

  it("fails the whole list when a later page fails", async () => {
    const connecteam = fakeConnecteam(page(fields(1, 38)), json({}, 403));
    const result = await clientFor(connecteam).listCustomFields();
    expect(result).toMatchObject({ outcome: "error", status: 403 });
  });
});
