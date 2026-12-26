# Termination stops the sync for that employee and alerts; EH is never changed

Once EH shows an employee's end date (`endDate`, with `status`, on the employee in the AU OpenAPI spec, https://api.keypay.com.au/swagger-au.json):
- The sync never creates EH leave dated after it. Such a request is held, and an Admin alert is sent. Leave on or before the end date is sent as normal.
- Unpaid Synced leave after the end date is not declined automatically. It's reported once in an Admin alert to the payroll admin (not a Pay correction alert, which is about finalised pay runs).
- **Until the end date arrives, balances keep syncing.** From the end date on, the sync stops writing that employee's balances, and if they're still active in Connecteam, their Mirrored balance is set to 0 (decided 2026-12-22).
- Archiving the user in Connecteam stops all syncing for them.

We chose this because termination pay, including leave payout and any leave already booked, is a payroll decision made in EH while the final pay is worked out. The sync should step aside and tell a person, not change EH mid-process.

We act on the end date itself, not on its first appearance, because an end date is usually entered weeks ahead, at the start of a notice period. Stopping then would show the employee 0 hours and block leave they're entitled to take before their last day.

Rejected:
- automatically declining future leave in EH once there's an end date
- stopping all syncing as soon as an end date is entered

## Consequences

- **EH doesn't stop leave after an end date (tested 2026-12-22, demo test E3 part A).** An auto-approved request dated after the end date came back `Approved`, even on an employee already `Terminated`, and changing the end date later didn't cancel it. The sync's own end-date check is the only guard.
- **`status` is `Terminated` as soon as an end date is entered**, even one five weeks in the future (tested, E3 part A). So `status` says only that an end date exists, not that it has passed. The sync compares `endDate` with the date itself.
- The sync reads employment status and `endDate` only from the employee GET. Changed 2026-12-23: it uses the list, `GET /employee/unstructured` with `$select` and a filter on `Id`, instead of `GET /employee/unstructured/{id}`, which ignores `$select` and sends the whole record, tax and bank details included. Both gave the same `status` for all 11 employees in the test business. The `status` in a create or update response is setup completeness (`Complete`/`Incomplete`), not employment status (tested, E3 part A).
- EH only takes a termination reason from its own list (Voluntary cessation, Ill health, Deceased, Redundancy, Dismissal, Contract cessation, Transfer). The API can't clear a termination once it's set, and a terminated employee can't be deleted (tested, E3 part A).
- UNVERIFIED: whether a termination processed through a pay run (`POST /payrun/{payRunId}/terminate`) sets these fields the same way. Pay-run tests are on hold.
- **Holding leave needs no time zone (2026-12-26, #9):** it compares two calendar dates, the leave's last day and the end date. Leave on the end date itself is sent.
- **The payroll business's time zone decides that an end date has arrived (decided 2026-12-26, #9).** Workers run in UTC, up to 11 hours behind eastern Australia. It's one setting per client, such as `Australia/Melbourne`, and #10 adds it. EH gives the business's state but no time zone. The daily Balance sync runs at 17:07 UTC, when all of mainland Australia has the same date, so the zone only matters to a sync at another time. Rejected: each employee's own zone, because EH doesn't hold one.
