# Leave entered directly in EH counts in the balance only, never as a Connecteam request

Leave entered directly in EH Payroll, by a payroll admin or through EH's self-service app, reaches Connecteam only through the Mirrored balance. That balance already subtracts every approved, unpaid EH leave request, whoever entered it (ADR-0006). The sync never creates a Connecteam request for it. Setup guidance asks the client to turn off leave requests in EH's self-service app, so Connecteam stays the only place employees request leave. Leave keyed in EH by a payroll admin is still fine; if the employee also requests those dates in Connecteam, that request is held (ADR-0023).

We chose this because copying EH leave into Connecteam as an approved request (`POST /time-off/v1/requests`, https://developer.connecteam.com/llms.txt; whether it can create an approved request is UNVERIFIED) would put it in the Reconciliation poll's path as a new approval. Each copy would then need its own Claim and marker to avoid being created back in EH and paid twice. That's a second path into pay to protect, for display only.

## Consequences

- Managers don't see EH-entered absences in Connecteam's schedule. Showing them can be added later as its own feature, with its own duplicate guard.
