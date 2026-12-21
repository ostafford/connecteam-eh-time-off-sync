# The Mirrored balance is EH's balance less Committed leave

The number written to Connecteam is EH's Leave balance minus Committed leave:
- minus approved EH leave records not yet paid, `Σ(totalHours − hoursApplied)`, whoever entered them
- minus approved Connecteam leave not yet in EH (Held leave or in flight)

We chose this because Connecteam deducts leave when it's approved and its balance update overwrites the value ([docs](https://developer.connecteam.com/docs/time-off-policies-balances)), while EH pays leave later in a pay run. Pushing EH's raw balance would put approved-but-unpaid hours back in Connecteam, so they could be booked twice.

Rejected: pushing the raw EH balance; pushing only changes in EH's balance (Connecteam has no "add" mode, so errors would stack up).

## Consequences

UNVERIFIED as of 2026-12-21; check with read-only calls before build. The formula changes if either answer differs:
- Does `GET .../employee/{id}/leavebalances` `accruedAmount` already subtract approved, unpaid leave? If yes, drop the second line.
- Does `hoursApplied` on a leave request mean hours already paid in a pay run? (AU OpenAPI spec, https://api.keypay.com.au/swagger-au.json)
