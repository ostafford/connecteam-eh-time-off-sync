# Go-live: snapshot existing leave, and let the admin link, send or ignore each

At setup, the sync takes a Go-live snapshot of every Connecteam Leave request in the poll window and sends none of them. For each approved one (Pre-existing leave), it looks for EH leave with the same employee, mapped category and dates. An exact single match is offered to the admin as "already in EH". The admin decides each one in a leave link stage:
- **already in EH:** linked to its EH record and tracked as Synced leave, so later edits and cancellations follow ADR-0009
- **send to EH:** synced as new
- **ignore**

After go-live, only requests not in the snapshot are synced automatically.

A snapshot is needed because Connecteam requests have no approval or creation timestamp ([docs](https://developer.connecteam.com/docs/time-off-get-time-off-requests)), so "approved after go-live" can't be filtered by date. Syncing everything was rejected because leave already keyed into EH by hand would be created twice. A snapshot with no link stage was rejected because later cancellations of pre-existing leave would never reach EH.

## Consequences

- The admin's confirmation is the safeguard, as in `eh-payroll-sync`'s link stage. Auto-matching never links or sends anything by itself.
- Pre-existing leave the admin hasn't decided yet counts as Committed leave in the Balance sync only once it's linked or sent. Until then, the Mirrored balance isn't written for that employee, so their balance doesn't jump.
