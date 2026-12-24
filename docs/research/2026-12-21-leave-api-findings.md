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
- **`duration { units, amount }`** appears only on approved requests: "the amount deducted from the employee's balance", in the policy's unit, **frozen at approval time**. For all-day requests it follows the policy work schedule. VERIFIED, same page. **Corrected 2026-12-22 (tested live, demo test C2): an admin editing a part-day request's times recalculates it.** All-day requests are untested (C5). **Tested live 2026-12-23:** a denied request leaves `duration` out altogether; it isn't sent as `null`, as the C2 to C4 notes have it.
- **Partial-day requests** (`isAllDay: false`) must start and end on the same date. VERIFIED: https://developer.connecteam.com/docs/time-off-requests
- **Webhooks:** there's no Time Off webhook. Time-off events come through the **Time Activity** webhook with `activityType: time_off`, in four cases: `user_add_request` (pending), `admin_approved_add_request`, `auto_approved_add_request`, and `admin_add` (admin created it directly).
  - Declines arrive only as the generic `admin_declined_request`.
  - **`admin_edit` and `admin_delete` list shift and manual_break only, not time_off.** So editing or rejecting an already-approved time-off request has no documented event.
  - The payload is scoped by `timeClockId`.
  - VERIFIED: https://developer.connecteam.com/docs/time-activity-webhook-1
  - Time Activity is part of the time clock, an Operations-hub feature. Whether a client without the Operations hub can subscribe is UNVERIFIED.

### Added 2026-12-23, for the client (#3)

"Tested" means live, read-only, on the demo account. "Docs" means read on the page only.

- **Rate limits depend on the plan** (docs: https://developer.connecteam.com/docs/rate-limiting-1): Small Business Plan 5 a minute and 100 a day, Expert 100 and 10,000, Enterprise 200 and 20,000. They're "per account, not per API key".
- **How they're counted** (tested):
  - Users, time-off requests, policy types and balances all share one count, and calls answered 400 or 404 count too.
  - The minute resets on the clock minute and the day at midnight UTC. `x-ratelimit-minute-reset` and `x-ratelimit-day-reset` are Unix seconds, written like `1798070400.0`.
  - The 400 and 404 responses carried no `x-ratelimit-*` headers.
  - Not tested: a real 429. The docs mention no `Retry-After`.
- **Paging** (tested): requests and users give `paging.total`; balances give only `paging.offset`. An offset past the end gives an empty page, not an error.
- **Row order isn't always fixed** (tested, identical calls seconds apart with nobody editing):
  - Users came back in the same order each time, by user ID.
  - Requests are sorted by start date, latest first, and ones that start on the same day swap places.
  - Balances have no visible order, and neighbours swap places.
  - So pages that only touch can miss a row. The client overlaps request pages and checks the total, and asks for balances by `userIds`.
- **Balances without `userIds`** (tested) cover everyone on the policy type, 100 per page, including about 50 people the user list doesn't return even with `userStatus=all`.
- **Balances with 100 `userIds`** (tested, on all four policy types) returned exactly those 100 people.
- **Users** (tested): `userStatus` accepts `active` (the default), `archived` or `all`; the largest page is 500 (docs).
- **A range over 365 days** (tested) → HTTP 400 "Date range must not exceed 365 days".
- **An unknown user ID** on balances (tested) → HTTP 200 with no rows.
- **Setting a balance** returns the saved row under `data.balance` (docs: https://developer.connecteam.com/docs/time-off-policies-balances). The call itself was tested in C1.
- **No pending request** exists on the demo account, so its shape (no `replyingManagerId`, no `duration`) is assumed.

### Added 2026-12-23, for the EH client (#4)

"Tested" means live on the test EH business. "Docs" means read on the page only.

- **Rate limit** (docs: https://api.keypay.com.au/australia/guides/Usage.html): "currently limited to 5 requests per second per API key per IP address". No daily limit is mentioned, and nothing says what a throttled response looks like.
- **Rate-limit headers** (tested): every response, 404s included, has `X-Rate-Limit-Limit: 1s`, `X-Rate-Limit-Remaining` and `X-Rate-Limit-Reset` (such as `2026-12-23T20:36:50.0000000Z`, the next clock second). They count each URL path separately, whatever the query: four calls in one second to one path left 1, and four to four paths left 4 each. Not tested: a real 429.
- **Paging** (docs: https://api.keypay.com.au/guides/ODataFiltering.html): `$top` is 100 by default and at most.
  - Tested: employees with `$top=200` → HTTP 400. Leave, categories and pay runs accept `$top=101`.
  - Tested: `$orderby=Id` with `$filter=Id gt <last>` works on employees, leave categories, one employee's leave and pay runs. The client pages this way. No list in the test business is longer than one page, so a real second page was only tried with 3 employees at a time.
  - Tested: employees came back in ID order in 5 identical calls. No list gives a total.
- **`$select`** (tested): works on the employee list, so tax and bank details are never sent. `GET /employee/unstructured/{id}` ignores it and sends all 145 fields.
- **A filter EH can't use** (tested) → HTTP 500, not 400. That covers a made-up field, and `isFinalised` on pay runs.
- **The business-wide leave list leaves records out** (tested): `GET /leaverequest?status=Cancelled`, with and without dates, gave none while one terminated employee's own list had two. The client uses the per-employee list only.
- **Leave balances** (tested) left out the two categories with `isBalanceUntracked: true`.
- **The estimate for a category in days** (tested) puts days in `hours` (ADR-0004). A leave category ID that doesn't exist still gets an estimate, with null balances.
- **Error bodies** (tested) come in three shapes: a problem object with `title` (404), `{ "message": … }` (500), and a bare JSON string (400 from a repeated decline).
- **Create and decline through the client** (tested): see E3 and E5 in the checklist.
- **No pay run exists** in the test business, so pay run and pay run leave responses follow the spec and test E3 part B. Their fixtures are made up.

### Added 2026-12-24, for the leave type mapping check (#5)

All tested live with `npm run check:leave-types`, read-only, on the Connecteam demo account and the test EH business.

- **None of the demo account's own policy types passes.** The four are: hours and unlimited (two policies), hours and unlimited, days and unlimited, days and fixed. The check refused all four.
- **The test business's 12 leave categories:** 6 in hours with a balance, 1 in hours without, 3 in days with a balance, 1 in days without, and 1 in weeks. The check refused each kind except the first.
- **A pair that passes:** policy type `[research] #5`, made for this test in the UI with a limit, hours, fixed accrual of 0 and "Limit negative balance" on at 0, paired with an EH category in hours. It passed with its policy confirmed, and was refused without. The same policy reported `accrualType: "hourly"` before its accrual was switched to fixed, and was refused.
- **A wrong EH business ID** → HTTP 404 on `GET /business/{id}/leavecategory`.
- **Not tested live:** a policy type that mixes good and bad policies, and one with no policies. Those tests use made-up responses.
- **Not tested:** what `accrualType` a policy whose limit is "managed in another system" reports. If it's `fixed`, only the confirmation by hand catches it: that option has no "Limit negative balance" setting (C1).

### Added 2026-12-24, for matching employees (#6)

All tested live, read-only, on the Connecteam demo account and the test EH business.

- **Custom field definitions:** `GET /users/v1/custom-fields` gives each field's `id`, `name` and `type`, 10 a page by default. `paging` has only an `offset`, no total. `limit` 100 and 500 were accepted, and two pages of 20 gave the same 38 fields in the same order as one page.
- **A blank field is left off the profile.** Across 105 users, no text field was empty or null: anyone without an answer didn't have the field. So a run can't tell a blank field from a deleted one for one person, only when nobody has it.
- **Matching on the CT User ID:** 105 users and 11 EH employees gave 10 matched, 94 with no EH employee and 1 archived.
- **Matching on a text field nobody uses for Payroll IDs:** 9 blank, 95 with no EH employee, 1 archived. A date field and a made-up field ID were both refused.
- **Made-up data only:** a duplicate on either side, IDs that differ in capitals, spaces or zeros, a match to a Terminated or Incomplete employee, and an archived user sharing an active user's ID. Neither account has these.

## Read-only calls that would settle what's left

1. EH Payroll: `GET https://api.yourpayroll.com.au/api/v2/business` confirms the client is on Payroll and gives `businessId`.
2. EH Payroll: `GET .../business/{businessId}/leavecategory` gives units per category and `isBalanceUntracked`.
3. EH Payroll: `GET .../employee/{id}/leavebalances`, with and without `asAtDate`, for someone with future approved leave.
4. EH Payroll: `GET .../employee/{id}/leaverequest/estimate?fromDate=&toDate=&leaveCategoryId=` for a part-timer, to see the response shape.
5. Connecteam: `GET https://api.connecteam.com/time-off/v1/policy-types` gives each policy's unit and accrual type.
6. Connecteam: `GET /time-off/v1/requests?startDate=&endDate=&statuses=approved&statuses=pending&statuses=denied` over a window that includes an approved request you then rejected in the UI. Does it show as `denied`, and does its `duration` disappear?
