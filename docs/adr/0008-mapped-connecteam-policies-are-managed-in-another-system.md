---
status: superseded by ADR-0020
---

# Mapped Connecteam policies use "limit managed in another system", in hours, with no negatives

Every Connecteam policy in the Leave type mapping is set up with the time-off limit "managed in another system", the unit in hours, and negative balances not allowed. Connecteam's help describes this choice when you create a policy ([help](https://help.connecteam.com/en/articles/6743822-creating-time-off-policies), read 2026-12-21). We chose it so Connecteam never accrues hours of its own: any hours it added between Balance syncs could be booked and sent to EH even though EH never granted them, and the Hours check would not catch that.

## Consequences

- UNVERIFIED; must be proven in the demo Connecteam account before build:
  - such a policy keeps a balance that `PUT /time-off/v1/policy-types/{id}/balances/{userId}` can set
  - it deducts that balance on approval
  - it refuses a request larger than the balance
  - it reports an `accrualType` other than `hourly`

  See `docs/research/demo-verification-checklist.md`.
- **Risk seen 2026-12-21 (screenshot of the Connecteam policy form, user's demo account):** choosing "The limit is managed in another system" shows only a "System name" and "Link" so that users know "where to view and manage their time off limits". That suggests such a policy may keep **no balance at all** in Connecteam, which would fail C1. Treat the fallback as likely until C1 is run. The policy must also be visible to users ("Policy visibility" ≠ Hidden), or employees can't request against it.
- If it fails any of those, the fallback is a limited policy with fixed accrual of 0 hours per cycle, with the other settings unchanged. Record that by superseding this ADR.
- The setup and deploy check refuses any mapped policy whose unit is not `hours`, or whose `accrualType` is `hourly`.

**Superseded 2026-12-22 by ADR-0020.** Demo test C1 showed "managed in another system" offers no balance limits; the fallback above passed and is now the decision.
