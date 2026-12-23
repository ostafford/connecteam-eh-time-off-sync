# Balance sync runs on pay run finalised, on each new leave record, and daily

An employee's Mirrored balances are recalculated and written to Connecteam:
- when EH finalises a pay run that includes them, via an EH Payroll webhook
- right after the sync creates an EH leave record for them
- once a day for everyone, as a safety net for missed webhooks and for leave keyed directly in EH

Immediately before each Connecteam write, the employee's approved Connecteam requests are read again, so an approval made mid-calculation is still counted as Committed leave. We chose this because pay runs are when balances change most, so a schedule alone would leave Connecteam showing stale hours, such as 90 h while EH says 98 h. Events alone have no recovery if a webhook is lost.

## Consequences

- A small race remains. An approval landing between the re-read and the write can be wiped from the Mirrored balance, because Connecteam's update overwrites ([docs](https://developer.connecteam.com/docs/time-off-policies-balances)). The next run corrects it.
- EH Payroll webhooks are registered at `POST /api/v2/business/{businessId}/webhookregistrations` with `filters[]` and a `secret` (AU OpenAPI spec, https://api.keypay.com.au/swagger-au.json). The pay-run-finalised filter name and the delivery's signing scheme are UNVERIFIED as of 2026-12-21.
