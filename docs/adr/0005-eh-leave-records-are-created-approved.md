# EH leave records are created already approved

The sync creates each EH leave record with `automaticallyApprove: true` (a field of `HourLeaveRequestModel`, AU OpenAPI spec, https://api.keypay.com.au/swagger-au.json). Nobody approves it a second time in EH. Connecteam is the one place leave is approved. A second approval in EH would split ownership, and its usual failure is silent: leave approved and deducted in Connecteam, never approved in EH, never paid. Creating it approved is not itself a safeguard. The safeguards before pay are the Payroll ID match (ADR-0002), the strict mapping (ADR-0003) and the Hours check (ADR-0004).

Rejected: creating leave pending for a payroll admin to approve, and making the choice a per-client setting.

## Consequences

Before build, verify in a demo or test EH business (never a client's), using one test write:
- Does a request created with `automaticallyApprove: true` come back `Approved`, even where EH has its own approval workflow?
- Is it picked up by the next draft pay run on its own, or must it be applied (`POST /api/v2/business/{businessId}/payrun/{payRunId}/bulkapplyleaverequests` exists in the spec)?
- What does EH do when the leave would take the balance negative?

Results (demo test E3 part A, 2026-12-22):
- **Comes back `Approved`: tested yes.** The test business has no EH approval workflow configured, so a business with one is still untested.
- **Picked up by the next draft pay run: tested no** (demo test E3 part B, 2026-12-23). A draft created through the API left approved leave out, and an automatically paid employee got full ordinary hours instead. The leave has to be applied to the pay run. The payroll admin applies it, and the sync warns them when some is missing (ADR-0022). Drafts created in the EH UI are untested.
- **Would take the balance negative: tested.** EH approves it with no warning (`availableBalance` −7.2). The sync now holds such leave instead (ADR-0021).
