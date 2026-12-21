# Changed leave is fixed in EH automatically until paid, then only alerted

When Synced leave is cancelled, rejected or edited in Connecteam, what the sync does depends on whether EH has paid any of it yet (`hoursApplied` > 0 on the EH leave record):

- **Not paid, cancelled or rejected:** decline the EH leave record with the reason "Cancelled in Connecteam". We decline rather than delete, so EH keeps a record of what happened.
- **Not paid, edited:** decline the old record, then run the Hours check on the new details and create a new record, or hold it as Held leave. The old dates are never left in EH while the new ones wait.
- **Paid, fully or partly:** never change EH. Send a Pay correction alert to the payroll admin.

We chose this because a cancellation before pay day is the common case, and leaving it to a human risks paying cancelled leave. Once leave has been paid, fixing it is a pay adjustment, not a data sync.

Rejected: always alerting and never changing EH; always changing EH, even after pay.

## Consequences

- Connecteam sends no webhook for an admin editing or deleting time off ([docs](https://developer.connecteam.com/docs/time-activity-webhook-1)), and requests have no `updatedAt` ([docs](https://developer.connecteam.com/docs/time-off-get-time-off-requests)). These changes are found only by comparing a listing of Connecteam requests with Synced leave.
- UNVERIFIED, demo tests C2–C4 and E5: how a rejected, edited, cancelled or deleted request shows up in the Connecteam API, and whether EH's decline works on a request that's already been paid. If an unpaid record can't be declined, fall back to `DELETE` and record that here.
- Whether `hoursApplied` means "paid in a pay run" is demo test E1. This decision depends on it.
