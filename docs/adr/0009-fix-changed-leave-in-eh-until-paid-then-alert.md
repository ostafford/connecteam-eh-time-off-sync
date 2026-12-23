# Changed leave is fixed in EH automatically until paid, then only alerted

When Synced leave is cancelled, rejected or edited in Connecteam, what the sync does depends on whether EH has applied any of it to a pay run (`hoursApplied` > 0 on the EH leave record), and whether that pay run is finalised:

- **Not in a pay run, cancelled or rejected:** decline the EH leave record with the reason "Cancelled in Connecteam". We decline rather than delete, so EH keeps a record of what happened.
- **Not in a pay run, edited:** decline the old record, then run the Hours check on the new details and create a new record, or hold it as Held leave. The old dates are never left in EH while the new ones wait.
- **In a draft pay run (added 2026-12-23):** EH refuses to decline it. Alert the payroll admin to take the leave out of the draft. Once `hoursApplied` is back to 0, the sync carries on as above by itself. If the pay run is finalised first, the next rule applies.
- **In a finalised pay run, fully or partly:** never change EH. Send a Pay correction alert to the payroll admin.
- **Re-approved after the sync declined it in EH (decided 2026-12-22):** treat it as new leave. Run the Hours check and the balance check (ADR-0021) on its current details, then create a new EH leave record, or hold it as Held leave. This is the same path as the second half of an edit. If the sync never declined the EH record (it was paid, so only alerted), a re-approval with unchanged details changes nothing in EH.

We chose this because a cancellation before pay day is the common case, and leaving it to a human risks paying cancelled leave. Once leave has been paid, fixing it is a pay adjustment, not a data sync.

Rejected: always alerting and never changing EH; always changing EH, even after pay. For re-approval, also rejected: only alerting an admin to raise a fresh request (the leave stays out of EH until someone acts, possibly past pay day), and re-approving the declined EH record (untested whether EH allows it, and it muddles EH's history).

## Consequences

- Connecteam sends no webhook for an admin editing or deleting time off ([docs](https://developer.connecteam.com/docs/time-activity-webhook-1)), and requests have no `updatedAt` ([docs](https://developer.connecteam.com/docs/time-off-get-time-off-requests)). These changes are found only by comparing a listing of Connecteam requests with Synced leave.
- **How changes show in the Connecteam API (tested 2026-12-22, demo tests C2–C4):** an admin edit changes the request in place (same `id`, `duration` recalculated); a decline sets `status: "denied"` and removes `duration`, and the request is listed only when `denied` is in `statuses`, so the poll must always ask for all three statuses. An employee can't cancel an approved request in the app, and an admin can't delete a request at all, so a request never vanishes. A declined request can be re-approved with the same `id`, and nothing on it shows it was ever declined.
- So one Connecteam request can have several EH leave records over its life, one per Round (ADR-0011).
- **Declining an unpaid EH leave record works (tested 2026-12-23, demo test E5 part A):** its status becomes `Rejected` and its hours are available again. The `DELETE` fallback isn't needed.
- **EH's API does allow a `Rejected` record to be re-approved** (tested, E5 part A), which was unknown when this was decided. The decision stands: a new Round keeps EH's history clear. It does mean a person might re-approve an old Round's record in EH, so before creating a new Round the sync must check that every earlier Round's record is still `Rejected` or `Cancelled`. If one isn't, it creates nothing and alerts the admin. The Reconciliation poll also looks for an earlier Round's record that has become `Approved` again after its replacement was created, and alerts the admin, because both would be paid.
- UNVERIFIED, demo test E5 part B: what EH's decline does on a request that's already been paid.
- **`hoursApplied` > 0 means applied to a pay run, possibly only a draft (tested 2026-12-23, demo test E3 part B).** EH refuses to decline leave in that state (HTTP 400). Deleting the draft puts `hoursApplied` back to 0. So the sync must check `isFinalised` on the pay run, not `hoursApplied` alone. Declining after `hoursApplied` returns to 0 wasn't itself tested.
