# The payroll admin applies leave to pay runs; the sync only warns when some is missing

EH doesn't put approved leave into a pay run on its own. In demo test E3 part B (2026-12-23), a draft pay run created through the API left out an approved request, and an automatically paid employee got full ordinary hours instead. So creating the EH leave record isn't enough to get leave paid.

The payroll admin applies the leave in EH, as part of preparing the pay run. The sync never changes a pay run. It sends the payroll admin an Admin alert in two cases:
- **A draft is missing leave:** a pay run that isn't finalised covers the dates of Synced leave that isn't fully applied (`hoursApplied` < `totalHours`). One alert per pay run lists every such employee, their dates and hours. A new alert goes out only if more leave is found missing later.
- **A finalised pay run missed leave:** the leave's dates fall in a finalised pay run and it still isn't fully applied. The employee was probably paid ordinary hours for it, so this is a Pay correction alert.

We chose this because a pay run is the payroll admin's work in progress, and changing it under them could alter pay they've already checked. It also keeps the integration's EH user to reading pay runs (ADR-0016).

Rejected: the sync applying leave itself with `POST /payrun/{payRunId}/bulkapplyleaverequests`. It works (tested, E3 part B), but it gives the sync a direct hand in pay.

## Consequences

- If the admin ignores the alert, the leave isn't paid as leave and the EH balance doesn't go down. Until it's applied, those hours stay in Committed leave, so the employee can't book them again.
- The Reconciliation poll also lists EH pay runs that aren't finalised. EH answers HTTP 500 to a `$filter` on `isFinalised` (tested 2026-12-23), so the client lists every pay run and picks them out. The finalised check runs on the pay-run-finalised webhook and in the daily run (ADR-0007).
- The setup guide tells the payroll admin that applying leave is a step in every pay run.
- UNVERIFIED: whether a draft created in the EH UI behaves the same, or whether EH has a setting that applies leave automatically. Ask the client's payroll admin how leave gets into their pay runs today. If EH does it for them, the alerts simply stay quiet.
- UNVERIFIED: whether ordinary hours drop to match when leave is applied for an automatically paid employee.
