# Mapped Connecteam policies use "limit managed in another system", in hours, with no negatives

Every Connecteam policy in the Leave type mapping is set up with the time-off limit "managed in another system", the unit in hours, and negative balances not allowed. Connecteam's help describes this choice when you create a policy ([help](https://help.connecteam.com/en/articles/6743822-creating-time-off-policies), read 2026-12-21). We chose it so Connecteam never accrues hours of its own: any hours it added between Balance syncs could be booked and sent to EH even though EH never granted them, and the Hours check would not catch that.

## Consequences

- UNVERIFIED; must be proven in the demo Connecteam account before build:
  - such a policy keeps a balance that `PUT /time-off/v1/policy-types/{id}/balances/{userId}` can set
  - it deducts that balance on approval
  - it refuses a request larger than the balance
  - it reports an `accrualType` other than `hourly`

  See `docs/research/demo-verification-checklist.md`.
- If it fails any of those, the fallback is a limited policy with fixed accrual of 0 hours per cycle, with the other settings unchanged. Record that by superseding this ADR.
- The setup and deploy check refuses any mapped policy whose unit is not `hours`, or whose `accrualType` is `hourly`.
