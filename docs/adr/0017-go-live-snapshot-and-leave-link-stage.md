# Go-live: snapshot existing leave, and let the admin link, send or ignore each

At setup, the sync takes a Go-live snapshot of every Connecteam Leave request in the poll window and sends none of them. For each approved one (Pre-existing leave), it looks for EH leave with the same employee, mapped category and dates. An exact single match is offered to the admin as "already in EH". The admin decides each one in a leave link stage:
- **already in EH:** linked to its EH record and tracked as Synced leave, so later edits and cancellations follow ADR-0009
- **send to EH:** synced as new
- **ignore**

The snapshot records each request's status. What happens after go-live depends on it (decided 2026-12-23):
- **Not in the snapshot, created after go-live:** synced automatically once approved.
- **Pending or denied in the snapshot, approved later:** synced automatically once approved, as new leave. First the sync looks for EH leave for the same employee and mapped category on any of the same dates. If it finds any, nothing is sent: the request joins the leave link stage and the admin is alerted.
- **Not in the snapshot, created before go-live** (its dates were outside the poll window at setup): treated as Pre-existing leave once approved. It joins the leave link stage and the admin is alerted. A request with no `createdAt` is treated the same way.

The original rule synced only requests not in the snapshot. A request that was pending at go-live and approved later was neither synced nor shown to the admin, so it would never have reached EH and nobody would have been told.

A snapshot is needed because Connecteam requests don't say when they were approved. They do carry `createdAt` (tested 2026-12-22, demo test C1), but a request created before go-live can be approved after it, so "approved after go-live" can't be filtered by date. Syncing everything was rejected because leave already keyed into EH by hand would be created twice. A snapshot with no link stage was rejected because later cancellations of pre-existing leave would never reach EH.

## Consequences

- The admin's confirmation is the safeguard, as in `eh-payroll-sync`'s link stage. Auto-matching never links or sends anything by itself.
- Pre-existing leave the admin hasn't decided yet counts as Committed leave in the Balance sync only once it's linked or sent. Until then, the Mirrored balance isn't written for that employee, so their balance doesn't jump.
- A request that was pending or denied in the snapshot follows the normal rules once approved: the Hours check, the balance check (ADR-0021), a Claim, and Round 1 (ADR-0011).
- `createdAt` was seen in live responses. It isn't in the API findings' reading of the docs, so the setup check should confirm it's present.
- Open: what happens when leave the admin chose to ignore is later edited, or declined and re-approved, in Connecteam.
