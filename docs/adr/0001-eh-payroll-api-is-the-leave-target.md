# EH Payroll's API is the only EH API this sync uses

The client runs pay in Employment Hero Payroll (formerly KeyPay), so the sync reads balances from, and writes leave to, the Payroll API (`api.yourpayroll.com.au/api/v2`, API key, `businessId`). It never uses the EH HR platform API (`api.employmenthero.com`, OAuth 2.0). We chose this because leave paid in a pay run has to exist in Payroll. Also, the HR platform's leave-balance endpoint states "Payroll-connected organisations are not yet supported" ([docs](https://developer.employmenthero.com/api-references/leave-balance/get-leave-balances), read 2026-12-21). Payroll alone covers balances, leave categories, hours estimates, and creating (optionally already approved), updating, declining and deleting leave requests (AU OpenAPI spec, https://api.keypay.com.au/swagger-au.json).

## Consequences

- Auth is a Payroll API key, the same as `eh-payroll-sync`. There's no OAuth token refresh to run.
- Payroll's create-leave body has no `externalId` or other caller-supplied key, so EH can't de-duplicate for us. Preventing duplicate EH leave records is entirely the sync's job.
- If a client also uses EH HR for leave approvals, that's a second place where leave gets approved, and this design doesn't support it without revisiting this decision.
