# Demo verification checklist

Facts the design rests on that the docs don't settle. Each one must be proven in the **demo** accounts (Connecteam demo, a test EH Payroll business), never a client's, before the code that depends on it is built. Record the result and date next to each item, and update the ADR it names.

## Connecteam

- [x] **C1 (ADR-0008 → ADR-0020)** A policy with the limit "managed in another system" keeps a balance the API can set, deducts on approval, blocks a request larger than the balance, and reports `accrualType` ≠ `hourly`.
  Steps: create a test policy, then `GET /time-off/v1/policy-types`, `PUT .../balances/{userId}` to 10, request and approve 4 h (balance should be 6), then request 8 h (should be blocked). Also check that the employee sees the balance in the app. The form for this option only asks for an external "System name" and "Link", so it may keep no balance at all.

  **Result, tested live 2026-12-22 (Connecteam demo, one non-admin demo user): ADR-0008 as written fails; its fallback passes every check. ADR-0008 superseded by ADR-0020 (decided 2026-12-22).**
  - *Tested (UI):* "The limit is managed in another system" offers no balance limits, so there is no "Limit negative balance" setting. A policy can't be "managed in another system" and "no negative balance" at once.
  - The rest was run on ADR-0008's fallback: "Yes, there is a limit", hours, accrual 0 hours per cycle, "Limit negative balance" on at 0 hours, admin approval on, "Fully visible". Notice period, duration limits, waiting period, blackout dates, max yearly usage, yearly accrual limit, carryover and maximum balance all off.
  - *Tested:* `GET /time-off/v1/policy-types` → the new policy: `unit: "hours"`, `accrualType: "fixed"`. Not `hourly`. (Every existing demo policy with no limit reports `unlimited`.) The API doesn't expose the accrual amount, so a setup check can refuse `hourly` but can't confirm the accrual is 0.
  - *Tested:* `GET /time-off/v1/policy-types/{typeId}/balances?userIds={id}` → one row: `units: "hours"`, `balance: 0.0`.
  - *Tested:* `PUT /time-off/v1/policy-types/{typeId}/balances/{id}` with `{"balance":10}` → HTTP 200, `balance: 10.0`. A GET then reads `10.0`. The employee's app shows "Balance left in your policy 10 hours".
  - *Tested:* employee requested 4 h (2027-01-11 09:00–13:00, partial day) and an admin approved it in the UI. Balance via GET: `6.0`, so Connecteam deducts on approval, even for future-dated leave. Admin view: "Balance including approved (including approved future requests) 6.00 hours". Request via `GET /time-off/v1/requests` (all statuses): `status: "approved"`, `isAllDay: false`, `duration: {units: "hours", amount: 4.0}`, `startTime "09:00:00"`, `endTime "13:00:00"`, `timezone`.
  - *Tested:* that request also carries **`createdAt`** (Unix seconds) and **`replyingManagerId`** (the deciding manager). This corrects `2026-12-21-leave-api-findings.md`, which said there is no `createdAt` and no approver field. There is still no `updatedAt`.
  - *Tested (UI):* employee then requested 8 h (2027-01-12 09:00–17:00) with 6 h left. The app showed "Balance after approval −2 hours" and **"The resulting balance exceeds the allowed negative balance."**, and greyed out "Send for approval". It's a balance block, and the request was never submitted.
  - *Not tested:* whether an admin creating a request for the employee (dashboard or `POST /time-off/v1/requests`) is held to the same limit.
  - *Not tested:* whether a "managed in another system" policy keeps a balance through the API at all. Moot if ADR-0008 moves to the fallback.
  - Created: policy type `[research] C1` with policy `[research] C1 managed` (UI), its balance for the test user, and one approved 4 h request on 2027-01-11. Cleanup: kept on purpose for reuse in C2–C4 (decided 2026-12-22); delete after C4.
- [ ] **C2** An approved request that an admin then rejects or edits in the UI: what does `GET /time-off/v1/requests` (all three statuses) show afterwards? Does the status become `denied`, does `duration` disappear, do the dates change in place, or does the request vanish?
- [ ] **C3** Can an employee cancel their own approved request, and how does it show in the API?
- [ ] **C4** Can an admin delete a request in the UI? (The API has no DELETE.) If so, how does a deleted request show, or not show, in the API?

## EH Payroll (test business)

- [ ] **E1 (ADR-0006)** Does `leavebalances` `accruedAmount` already subtract approved, unpaid leave? Does `hoursApplied` mean hours paid in a pay run? Lead: the ESS and manager estimate endpoints (`GET /api/v2/ess/{employeeId}/leave/estimate`, `GET /api/v2/business/{businessId}/manager/{employeeId}/leaverequest/estimate`) return `leaveBalance`, `approvedLeave` and `availableBalance` (models `EssLeaveEstimate` and `ManagerLeaveEstimate` in the AU OpenAPI spec). If `availableBalance` = balance − approved, unpaid leave, it may give ADR-0006's figure directly.
- [ ] **E2 (ADR-0004)** What does `leaverequest/estimate` return (`hours`, plus `details` as a list of strings) for a full-timer, a part-timer and a rostered casual? Over a range that includes a public holiday, is the holiday excluded, and how does `details` show it?
- [ ] **E3 (ADR-0005)** Does `automaticallyApprove: true` come back `Approved`? Is the request picked up by the next draft pay run on its own? What happens when it would take the balance negative? What happens to leave created after an employee's end date, and does `status` reliably show termination (ADR-0018)? Does a `notes` marker such as `CT:req-abc123` come back intact from `GET .../employee/{id}/leaverequest` (ADR-0011)?
- [ ] **E4 (ADR-0007)** The webhook filter name for pay run finalised, and how deliveries are signed.
- [ ] **E5** Leave already in a finalised pay run: what do `PUT`, `DELETE` and `decline` on that leave request return?
- [ ] **E6 (ADR-0016)** In the EH user-permissions screen: can a dedicated integration user be limited to reading employees, reading and writing leave, reading pay runs and registering webhooks, and does its API key then refuse anything else?
