# Leave that overlaps leave already in EH is held, not sent

Before creating an EH leave record, the sync looks for other EH leave for the same employee on any of the same dates, in any leave category, that isn't `Rejected` or `Cancelled`. If it finds any, the request becomes Held leave and the admin gets one Admin alert naming both. Nothing is written to EH.

We chose this because a payroll admin can still enter leave directly in EH (ADR-0019). If the employee also requests those dates in Connecteam, both records would be approved and both could be paid. ADR-0017 looks for this only for requests that were pending or denied at go-live. EH's estimate doesn't warn about it: it gave 7.6 h for a day that already had leave (tested 2026-12-22, demo test E1 part A).

**One exception:** a part-day request may share a date with part-day leave the sync itself created from another Leave request, such as two short appointments on one day. Their hours count together against the day's limit in ADR-0004, and their times can't cross (added 2026-12-26, #9): 09:00–12:00 and 10:00–13:00 would fit the day's hours, but pay the same time twice. Times in different time zones count as crossing.

Rejected:
- checking only the same leave category, because the same day could still be paid under two categories
- creating the leave and then alerting, because by then it's approved and will be paid unless someone acts before pay day

## Consequences

- The admin fixes the cause: decline the Connecteam request if the leave is already in EH, or remove the EH record if Connecteam's is the right one. The next Reconciliation poll re-checks it (ADR-0012). There's no override.
- The sync knows its own record by the ID on its Claim, not by the EH marker (ADR-0028). One that someone made longer than a day in EH no longer counts as part-day.
- EH leave records carry dates, not times. So part-day leave keyed in EH holds any Connecteam request for that date, even when the times don't clash.
- The check runs for every Round. Earlier Rounds of the same request are already `Rejected` or `Cancelled` by then (ADR-0009), so they don't count.
- During go-live, requests covered by ADR-0017 still go to the leave link stage instead of being held.
- UNVERIFIED: whether EH itself refuses a second leave request on the same dates.
