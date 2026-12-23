# The Mirrored balance is EH's balance less Committed leave

The number written to Connecteam is EH's Leave balance minus Committed leave:
- minus approved EH leave records not yet paid, `Σ(totalHours − hoursApplied)`, whoever entered them
- minus approved Connecteam leave not yet in EH (Held leave or in flight)

We chose this because Connecteam deducts leave when it's approved and its balance update overwrites the value ([docs](https://developer.connecteam.com/docs/time-off-policies-balances)), while EH pays leave later in a pay run. Pushing EH's raw balance would put approved-but-unpaid hours back in Connecteam, so they could be booked twice.

Rejected: pushing the raw EH balance; pushing only changes in EH's balance (Connecteam has no "add" mode, so errors would stack up).

## Consequences

- **`accruedAmount` does not subtract approved, unpaid leave (tested 2026-12-22, demo test E1 part A).** An approved 7.6 h request left `accruedAmount` at 40 h, with and without `asAtDate`. So the formula keeps its second line.
- **Possible shortcut, not adopted:** EH's manager estimate (`GET /api/v2/business/{businessId}/manager/{employeeId}/leaverequest/estimate`) returned `availableBalance` = `leaveBalance − approvedLeave` (40 − 7.6 = 32.4), which is the first two lines of the formula in one figure. We keep computing it ourselves until E1 part B shows how `approvedLeave` behaves once leave is partly paid. Revisit then.
- **`hoursApplied` does not mean paid (tested 2026-12-23, demo test E3 part B).** It fills in as soon as leave is applied to a draft pay run, while `accruedAmount` hasn't dropped. Until the pay run is finalised, this formula (and EH's own `availableBalance`) counts those hours as available, so the employee could book them twice. **NEEDS DECISION.** Proposed: also subtract leave applied in pay runs that aren't finalised (`isFinalised: false`), read from `GET /payrun/{payRunId}/leaveaccrued?includeLeaveTaken=true`.
- UNVERIFIED (E1 part B): that `accruedAmount` drops once the pay run is finalised.
