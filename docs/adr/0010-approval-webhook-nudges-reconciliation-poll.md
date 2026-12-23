# Approval webhook as a nudge, Reconciliation poll as the guarantee

Two paths notice Connecteam changes:
- **The Reconciliation poll**, every 5 minutes, lists all Leave requests (approved, pending and denied) from 60 days back to 300 days ahead. This fits the 365-day limit on the listing range ([docs](https://developer.connecteam.com/docs/time-off-get-time-off-requests)). It finds new approvals, edits and cancellations.
- **The Time Activity webhook**, for time-off events `admin_approved_add_request`, `auto_approved_add_request`, `admin_add` and `admin_declined_request` ([docs](https://developer.connecteam.com/docs/time-activity-webhook-1)). It reaches EH sooner.

The webhook is a nudge only: it triggers the same reconciliation for that one employee straight away. Its payload is never trusted as the request's current state, because there's no get-by-ID endpoint and the payload may be stale. So both paths share one processing path. Edits and deletions of time off fire no event, so polling is needed anyway.

The user chose this over polling alone, to get approvals into EH faster.

## Consequences

- The two paths can process the same approval at the same moment. Preventing a duplicate EH leave record is left to the idempotency design, not to timing.
- Deliveries are authenticated by comparing the `x-webhook-secret` header to our secret in constant time (the same scheme as `eh-payroll-sync`).
- UNVERIFIED: whether a request with no linked time clock (`timeClockId` omitted) fires the webhook at all. If not, those approvals arrive via the poll, up to 5 minutes later.
- Client guidance: approve leave at least 10 minutes before the pay run is processed.
- **Rate limits (response headers, demo and test accounts, read 2026-12-23):** Connecteam allows 200 requests a minute and 20,000 a day, its Enterprise limit (ADR-0025); EH Payroll's limit is per second, and appears to be 5. Other integrations may share the same allowance. Both clients must slow down to stay inside the limits, and the 5-minute poll must fit in the daily one.
