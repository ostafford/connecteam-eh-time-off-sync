# Demo verification checklist

Facts the design rests on that the docs don't settle. Each one must be proven in the **demo** accounts (Connecteam demo, a test EH Payroll business), never a client's, before the code that depends on it is built. Record the result and date next to each item, and update the ADR it names.

## Connecteam

- [ ] **C1 (ADR-0008)** A policy with the limit "managed in another system" keeps a balance the API can set, deducts on approval, blocks a request larger than the balance, and reports `accrualType` ≠ `hourly`.
  Steps: create a test policy, then `GET /time-off/v1/policy-types`, `PUT .../balances/{userId}` to 10, request and approve 4 h (balance should be 6), then request 8 h (should be blocked). Also check that the employee sees the balance in the app. The form for this option only asks for an external "System name" and "Link", so it may keep no balance at all.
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
