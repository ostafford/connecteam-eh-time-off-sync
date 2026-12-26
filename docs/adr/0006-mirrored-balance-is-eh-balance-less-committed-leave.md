# The Mirrored balance is EH's balance less Committed leave

The number written to Connecteam is EH's Leave balance minus Committed leave:
- minus approved EH leave records not yet applied to a pay run, `Σ(totalHours − hoursApplied)`, whoever entered them
- minus leave applied to pay runs that aren't finalised yet (added 2026-12-23): the `LeaveRequest` and `LeaveTaken` lines in `GET /payrun/{payRunId}/leaveaccrued?includeLeaveTaken=true` for each pay run with `isFinalised: false`. `LeaveTaken` lines, for leave typed straight into a pay run, were added 2026-12-26 from EH's API description. UNVERIFIED: that such leave never gets both kinds of line. If it does, it counts twice, which holds leave and never overpays it
- minus approved Connecteam leave not yet in EH (Held leave or in flight)

We chose this because Connecteam deducts leave when it's approved and its balance update overwrites the value ([docs](https://developer.connecteam.com/docs/time-off-policies-balances)), while EH pays leave later in a pay run. Pushing EH's raw balance would put approved-but-unpaid hours back in Connecteam, so they could be booked twice.

Rejected: pushing the raw EH balance; pushing only changes in EH's balance (Connecteam has no "add" mode, so errors would stack up).

## Consequences

- **`accruedAmount` does not subtract approved, unpaid leave (tested 2026-12-22, demo test E1 part A).** An approved 7.6 h request left `accruedAmount` at 40 h, with and without `asAtDate`. So the formula keeps its second line.
- **Shortcut rejected (2026-12-23):** EH's manager estimate (`GET /api/v2/business/{businessId}/manager/{employeeId}/leaverequest/estimate`) returned `availableBalance` = `leaveBalance − approvedLeave` (40 − 7.6 = 32.4), but it stops counting leave as soon as it's applied to a draft pay run. So it can't replace the formula.
- **`hoursApplied` does not mean paid (tested 2026-12-23, demo test E3 part B).** It fills in as soon as leave is applied to a draft pay run, while `accruedAmount` hasn't dropped. Without the third line, those hours would show as available until the pay run is finalised, and the employee could book them twice. A pay run finalised between the two reads can throw one result off; the next Balance sync corrects it.
- UNVERIFIED (E1 part B): that `accruedAmount` drops once the pay run is finalised.
