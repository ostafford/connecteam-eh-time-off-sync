# Leave API findings (2026-12-21)

What the official docs say about the leave endpoints this sync would use. Every claim cites the page it was read on.

- **VERIFIED**: read on that official page or in the official OpenAPI spec on 2026-12-21.
- **UNVERIFIED**: not read on an official page. Settle it with the read-only call given.

## EH Payroll (AU), `https://api.yourpayroll.com.au/api/v2`, API key

Source of truth: the official AU OpenAPI spec, https://api.keypay.com.au/swagger-au.json (linked as "OpenAPI specification" from https://api.keypay.com.au/australia/reference/leave-requests.html).

| Capability | Endpoint | Status |
|---|---|---|
| Create leave request | `POST /business/{businessId}/employee/{employeeId}/leaverequest`, body `HourLeaveRequestModel` | VERIFIED |
| Update leave request | `PUT /business/{businessId}/employee/{employeeId}/leaverequest/{leaveRequestId}` | VERIFIED |
| Delete leave request | `DELETE /business/{businessId}/employee/{employeeId}/leaverequest/{leaveRequestId}` | VERIFIED |
| Approve / decline | `POST .../leaverequest/{leaveRequestId}/approve` · `POST .../leaverequest/{leaveRequestId}/decline` (body `{ reason }`) | VERIFIED |
| Get one / list per employee | `GET .../leaverequest/{leaveRequestId}` · `GET .../employee/{employeeId}/leaverequest` | VERIFIED |
| List business-wide | `GET /business/{businessId}/leaverequest`, filters `Status`, `FromDate`, `ToDate`, `LeaveCategoryId`, `EmployeeId` | VERIFIED |
| Estimate hours | `GET .../employee/{employeeId}/leaverequest/estimate?fromDate&toDate&leaveCategoryId` | VERIFIED (response shape not yet checked) |
| Leave balances | `GET /business/{businessId}/employee/{employeeId}/leavebalances?asAtDate=` returns `[{ leaveCategoryId, leaveCategoryName, accruedAmount, unitType: Hours/Days/Weeks }]` | VERIFIED |
| Leave categories | `GET /business/{businessId}/leavecategory` (OData `$filter`): `leaveUnitType` Hours/Days/Weeks, `isBalanceUntracked`, `externalId` | VERIFIED |
| Webhooks | `GET/POST /business/{businessId}/webhookregistrations`: `{ webHookUri, secret, filters[], headers }` | VERIFIED (shape only; event names not yet checked) |

**Create body (`HourLeaveRequestModel`), all its fields:** `id`, `employeeId`, `leaveCategoryId`, `fromDate`, `toDate`, `hours`, `notes`, `automaticallyApprove`, `requireNotesForLeaveRequests`, `attachment`. VERIFIED.
- `automaticallyApprove` exists, so a request can be created approved in one call.
- **There is no `externalId` and no other caller-supplied key.** EH won't de-duplicate for us; idempotency is entirely ours.
- The request is in **hours** (`hours`). Response: `totalHours`, `hoursApplied`, `status`.

**`asAtDate` semantics:** whether future approved leave is deducted, and the default when it's omitted, are not stated. UNVERIFIED. Settle with: `GET .../employee/{id}/leavebalances` with and without `asAtDate`, for an employee who has future approved leave.

**Leave already applied to a pay run (locked; can only be edited or deleted after a payroll admin removes it from the pay run):** help.employmenthero.com is behind a bot challenge, so it couldn't be read. UNVERIFIED. The API error for this isn't documented either. UNVERIFIED.

**Event names for webhook filters** (e.g. leave request created, pay run finalised): UNVERIFIED. Settle with `GET /business/{businessId}/webhookregistrations` and the "Test Web Hook" page.

## EH HR platform, `https://api.employmenthero.com/api/v1`, OAuth 2.0

- **Leave balances: "This endpoint is only available for organisations using HR Leave with Leave Balance data. Payroll-connected organisations are not yet supported."** VERIFIED: https://developer.employmenthero.com/api-references/leave-balance/get-leave-balances
- The list leave requests page filters on payroll processing and exposes whether a request has been processed through payroll and when. VERIFIED: https://developer.employmenthero.com/api-references/leave-request
- Create, approve and decline endpoints, OAuth with PKCE, and leave webhooks: seen only in search excerpts. UNVERIFIED.

## Connecteam Time Off, `https://api.connecteam.com`, `X-API-KEY`

- **Plan:** API access needs the **Expert plan or higher**. `/time-off` endpoints are available only on the **HR & Skills** hub. VERIFIED: https://developer.connecteam.com/docs/api-access
- **Policy types:** `GET /time-off/v1/policy-types`. Each policy has `unit` (`hours` or `days`) and `accrualType` (`fixed`, `hourly` or `unlimited`). VERIFIED: https://developer.connecteam.com/docs/time-off-policies-balances
- **Balances:** `GET /time-off/v1/policy-types/{policyTypeId}/balances?userIds=` returns `{ userId, units, balance, policyId }`. `balance` is the "Remaining balance". VERIFIED, same page.
- **Set balance:** `PUT /time-off/v1/policy-types/{policyTypeId}/balances/{userId}` with `{ balance }`. The page says it **"sets the balance to the specified value. It does not add to or subtract from the existing balance."** VERIFIED, same page.
- **Requests:** `GET /time-off/v1/requests`, `POST /time-off/v1/requests`, `PUT /time-off/v1/requests/{requestId}`. **There is no DELETE and no get-by-ID.** VERIFIED: https://developer.connecteam.com/docs/time-off-requests
- **Status values are `approved`, `pending` and `denied` only.** There's no `cancelled`. VERIFIED, same page and https://developer.connecteam.com/docs/time-off-get-time-off-requests
- **Listing:** `startDate` and `endDate` are required (window of 365 days at most, and any overlapping request is returned). `statuses` defaults to `["approved"]`. Results are paginated, at most 100 per page. The docs page showed no `createdAt`, `updatedAt` or approver field: https://developer.connecteam.com/docs/time-off-get-time-off-requests. **Corrected 2026-12-22 (tested live, demo test C1): requests do carry `createdAt` (Unix seconds) and `replyingManagerId`. There's still no `updatedAt`.**
- **`duration { units, amount }`** appears only on approved requests: "the amount deducted from the employee's balance", in the policy's unit, **frozen at approval time**. For all-day requests it follows the policy work schedule. VERIFIED, same page. **Corrected 2026-12-22 (tested live, demo test C2): an admin editing a part-day request's times recalculates it.** All-day requests are untested (C5).
- **Partial-day requests** (`isAllDay: false`) must start and end on the same date. VERIFIED: https://developer.connecteam.com/docs/time-off-requests
- **Webhooks:** there's no Time Off webhook. Time-off events come through the **Time Activity** webhook with `activityType: time_off`, in four cases: `user_add_request` (pending), `admin_approved_add_request`, `auto_approved_add_request`, and `admin_add` (admin created it directly).
  - Declines arrive only as the generic `admin_declined_request`.
  - **`admin_edit` and `admin_delete` list shift and manual_break only, not time_off.** So editing or rejecting an already-approved time-off request has no documented event.
  - The payload is scoped by `timeClockId`.
  - VERIFIED: https://developer.connecteam.com/docs/time-activity-webhook-1
  - Time Activity is part of the time clock, an Operations-hub feature. Whether a client without the Operations hub can subscribe is UNVERIFIED.

## Read-only calls that would settle what's left

1. EH Payroll: `GET https://api.yourpayroll.com.au/api/v2/business` confirms the client is on Payroll and gives `businessId`.
2. EH Payroll: `GET .../business/{businessId}/leavecategory` gives units per category and `isBalanceUntracked`.
3. EH Payroll: `GET .../employee/{id}/leavebalances`, with and without `asAtDate`, for someone with future approved leave.
4. EH Payroll: `GET .../employee/{id}/leaverequest/estimate?fromDate=&toDate=&leaveCategoryId=` for a part-timer, to see the response shape.
5. Connecteam: `GET https://api.connecteam.com/time-off/v1/policy-types` gives each policy's unit and accrual type.
6. Connecteam: `GET /time-off/v1/requests?startDate=&endDate=&statuses=approved&statuses=pending&statuses=denied` over a window that includes an approved request you then rejected in the UI. Does it show as `denied`, and does its `duration` disappear?
