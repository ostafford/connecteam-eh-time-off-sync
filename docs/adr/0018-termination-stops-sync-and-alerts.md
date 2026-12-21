# Termination stops the sync for that employee and alerts; EH is never changed

Once EH shows an employee's end date (`endDate`, with `status`, on the employee in the AU OpenAPI spec, https://api.keypay.com.au/swagger-au.json):
- The sync never creates EH leave dated after it. Such a request is held, and an Admin alert is sent.
- Unpaid Synced leave after the end date is not declined automatically. It's reported in a Pay correction alert.
- The sync stops writing that employee's balances. If they're still active in Connecteam, their Mirrored balance is set to 0.
- Archiving the user in Connecteam stops all syncing for them.

We chose this because termination pay, including leave payout and any leave already booked, is a payroll decision made in EH while the final pay is worked out. The sync should step aside and tell a person, not change EH mid-process.

Rejected: automatically declining future leave in EH once there's an end date.

## Consequences

- UNVERIFIED: what EH does with leave created after an end date, and whether `status` alone is a reliable signal of termination. Add both to demo test E3 when it's run.
