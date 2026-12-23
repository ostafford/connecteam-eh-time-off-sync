# Match employees on Payroll ID only, never on email

The sync pairs a Connecteam user with an EH Payroll employee only when EH's `externalId` equals that user's Payroll ID: their CT User ID, or a Connecteam field the client chose at setup. Anyone without a unique match is an Unmatched employee. Nothing is synced for them, no balance pushed and no leave created, and an admin is alerted. This deliberately departs from `eh-payroll-sync`, which falls back to email for the first match. Here a wrong match writes leave into another person's pay, so a missed sync, which is visible and fixable, beats a silent mis-pay. Emails get reused and changed. Names collide.

## Consequences

- Before go-live, a one-off setup report lists every Connecteam user without a unique EH match, and every match whose emails disagree, so the admin can fix the External IDs in EH. The email check is a warning only. It never creates or blocks a match.
- The lookup is `GET /api/v2/business/{businessId}/employee/unstructured/externalid/{externalId}`, or one bulk `GET /api/v2/business/{businessId}/employee/details`, which returns `id`, `externalId` and `emailAddress` (AU OpenAPI spec, https://api.keypay.com.au/swagger-au.json, read 2026-12-21).
- **Changed 2026-12-23 (#4):** the client looks employees up with one bulk `GET /api/v2/business/{businessId}/employee/unstructured` and `$select`, instead of either call above. It asks only for the fields the sync uses, while the other two send addresses and more. It doesn't ask for `emailAddress` yet, so the setup report's email check will need that field added.
