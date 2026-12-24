# Mapped Connecteam policies are limited, accrue 0 hours, and can't go negative

Supersedes ADR-0008.

Every Connecteam policy in the Leave type mapping is set up as follows:
- the time-off limit is "Yes, there is a limit"
- the unit is hours
- fixed accrual is 0 hours per cycle
- "Limit negative balance" is on, at 0 hours

Connecteam then holds a balance the sync can overwrite, deducts it when a request is approved, and stops an employee from requesting more than it. The sync's Balance sync is the only thing that ever adds hours. Any hours Connecteam added itself could be booked and sent to EH without EH ever granting them, and the Hours check wouldn't catch that.

ADR-0008 chose "The limit is managed in another system" for the same reason. Demo test C1 (2026-12-22) showed that option offers no balance limits at all, so nothing in Connecteam would stop over-booking. The limited, zero-accrual policy passed every check in C1:
- `accrualType: "fixed"`
- `PUT …/balances/{userId}` sets the balance, and the employee sees it
- approval deducts it, even for future-dated leave
- a request over the balance is refused in the app with "The resulting balance exceeds the allowed negative balance."

Rejected: "managed in another system" (no limit), "No, it's unlimited" (no balance), and keeping Connecteam's own accrual.

## Consequences

- The setup and deploy check refuses any mapped policy whose `unit` isn't `hours` or whose `accrualType` isn't `fixed`. (Changed 2026-12-24: this refused only `hourly`, which let through `unlimited` policies, and they keep no balance.)
- Those settings belong to each policy, so every policy of a mapped policy type must pass. A policy type with no policies is refused: nobody can request against it. (Decided 2026-12-24.)
- The API doesn't expose the accrual amount or the negative-balance limit (`GET /time-off/v1/policy-types` gives only `unit` and `accrualType`). So a person confirms both by hand and records it by adding the policy's ID to the mapping's `confirmedPolicyIds`. The check refuses a policy that isn't there, so one added later blocks the next deploy until someone has looked at it (decided 2026-12-24). It can't notice a setting that changes after it was confirmed. A policy left accruing more than 0 would add hours between Balance syncs until the next sync overwrites them.
- The policy must be visible to users ("Policy visibility" ≠ Hidden), or employees can't request against it.
- The limit is enforced where the employee requests leave. Not tested (C1): whether an admin creating a request for an employee is held to the same limit.
- Details and raw results: `docs/research/demo-verification-checklist.md`, C1.
