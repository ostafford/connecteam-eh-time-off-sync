# Leave that would overdraw the EH balance is held, not sent

Before creating an EH leave record, the sync checks the request against what's really left in EH: the Leave balance, less approved EH leave not yet applied to a pay run, less leave in pay runs that aren't finalised. That's the EH part of ADR-0006's formula. (Changed 2026-12-23: this used EH's own `availableBalance`, which demo test E3 part B showed is too high while leave sits in a draft pay run.) If the request's hours are more than it, the request becomes Held leave, and the admin gets one Admin alert with the hours requested and the hours available. Nothing is written to EH. Every Reconciliation poll re-checks it, and it's sent once it fits, as with any Held leave (ADR-0012).

We chose this because EH doesn't stop it. Demo test E3 (2026-12-22) created an auto-approved 15.2 h request against an 8 h balance: EH returned `Approved` with no warning, and `availableBalance` became −7.2. Connecteam refuses a request over the Mirrored balance (ADR-0020), but a request can still get through:
- a Mirrored balance that's stale between Balance syncs
- two requests approved close together
- an admin entering leave in Connecteam for an employee (not tested)

Without this check, EH would pay leave the employee isn't owed, and nobody would be told.

Rejected:
- relying on Connecteam's block alone, which leaves those paths unwatched
- creating the leave and then alerting, because by then it's approved in EH and will be paid unless someone acts before pay day

## Consequences

- Each create checks against EH as it stands at that moment. Leave for one employee is sent one request at a time (ADR-0011), so two requests can't both pass against the same hours. Approved Connecteam leave not yet in EH isn't counted by the job, because each request is checked when it's sent. The poll does count it, as if each request that passes has been sent, so it can record which ones won't fit (2026-12-26, ADR-0028).
- **Built in #9 (2026-12-26):** hours are compared to 0.01, and a balance EH doesn't give, or gives in days or weeks, holds the leave. EH leaves categories with an untracked balance out of its list, and the setup check already refuses them (ADR-0003).
- The check needs its own reads: the leave balance, the employee's EH leave, and the pay runs that aren't finalised.
- Like any Held leave, it can't be forced through. An employer that allows negative leave balances has this leave held until the admin tops up the balance in EH, or edits or cancels the request in Connecteam. An override can be added later, as a new ADR, if real use needs one.
- **`availableBalance` is too high while leave sits in a draft pay run (tested 2026-12-23, demo test E3 part B):** it counts those hours as available until the pay run is finalised. So the sync computes the figure itself.
