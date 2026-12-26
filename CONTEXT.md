# connecteam-eh-time-off-sync

Keeps leave consistent between Connecteam and Employment Hero Payroll. Employees request leave and managers approve it in Connecteam; EH holds the balances and pays the leave. It is the second Connecteam ↔ EH integration, after `eh-payroll-sync`, and shares that project's vocabulary wherever the two overlap.

## Language

### Systems and ownership

**EH** / **Employment Hero Payroll**:
The payroll system of record for leave: it accrues balances and pays leave in pay runs. Specifically the Employment Hero Payroll product (formerly KeyPay), AU region, identified by `businessId` (ADR-0001).
_Avoid_: "Employment Hero" unqualified, EH HR platform, KeyPay (legacy name)

**Connecteam** / **CT**:
Where employees request leave and managers approve or deny it. Holds a mirror of each employee's EH balances so people can see what they have before they request.

### Leave

**Leave request**:
An employee's request for time off, made and decided in Connecteam ("time-off request" in Connecteam's UI and API). Its life in Connecteam is pending → approved or denied.
_Avoid_: time-off request (except when quoting Connecteam), leave application

**EH leave record**:
The leave request in EH Payroll that the sync creates, already approved, from an approved Leave request that passed its Hours check (ADR-0005). This is what a pay run pays.
_Avoid_: EH leave request (ambiguous with the Connecteam one), leave entry

**Leave balance**:
How much of one leave type an employee has, as EH holds it. The single source of truth for entitlement.
_Avoid_: entitlement, accrual (an accrual is one addition to a balance, not the balance)

**Mirrored balance**:
What the employee sees on their Connecteam time-off policy: the Leave balance less their Committed leave (ADR-0006). It's also the most they can request: Connecteam deducts approved leave from it and refuses a request that would take it below zero (ADR-0020). Never the source of truth; the sync overwrites it.
_Avoid_: CT balance (as if it were authoritative)

**Committed leave**:
Approved leave not yet paid out of the Leave balance. That's approved EH leave records not yet in a finalised pay run (leave in a draft pay run still counts), plus approved Leave requests not yet in EH (Held leave or in flight).
_Avoid_: pending leave (in Connecteam "pending" means not yet approved), booked leave

**Balance sync**:
Recalculating an employee's Mirrored balances and writing them to Connecteam. Runs for one employee when EH finalises a pay run that includes them or when the sync creates an EH leave record for them, and for everyone once a day (ADR-0007).
_Avoid_: balance push, refresh

**Leave type mapping**:
The per-client, one-to-one pairing of a Connecteam time-off policy type with an EH leave category (ADR-0003). Only mapped pairs are synced in either direction.
_Avoid_: policy mapping, category map

**Unmapped leave**:
An approved Leave request whose Connecteam policy type has no Leave type mapping. It is never sent to EH; an admin is alerted to key it by hand or add the mapping.
_Avoid_: unknown leave type

**Skipped request**:
An approved Leave request that isn't leave the sync sends, with the current reason: it's Unmapped leave, it's a kind of leave the sync doesn't handle yet, or its person is archived or an Unmatched employee. It's a record for people. Every poll decides again from fresh data. Never both this and Held leave.
_Avoid_: rejected request, failed request, Held leave (that's leave the sync would send)

**Hours check**:
The comparison made before an EH leave record is created: EH's own hours for the request (its estimate for all-day leave, the clock-time span for a partial day) against the hours Connecteam deducted (ADR-0004). They must agree, and a partial day can't be more than EH's estimate for that date.
_Avoid_: validation, reconciliation (that's a different, later comparison)

**Held leave**:
An approved Leave request the sync would send but deliberately hasn't, for one or more of these reasons:
- its Hours check failed, or can't be made because its times or hours are missing or impossible
- EH gives no hours for that day, or it's more part-day leave than the day has
- it would take the employee's EH Leave balance below zero, counting approved EH leave not yet paid (ADR-0021), or EH has no balance for that leave type
- it's dated after the employee's end date in EH (ADR-0018)
- it overlaps leave already in EH (ADR-0023)
- a record with its EH marker is already in EH, but it has no Claim
- it's still unknown whether other leave for the same employee reached EH

The admin is alerted once for each reason, with any figures, and fixes the cause: work hours in either system, the EH balance, the clashing EH leave, or the request itself. Every Reconciliation poll re-checks it and sends it once it passes every check. It can't be forced through (ADR-0012). A check that couldn't be made, because EH couldn't be read, neither holds nor releases anything. Distinct from eh-payroll-sync's Held employee.
_Avoid_: failed leave, stuck request

**Released leave**:
Leave that was Held and is now in EH. The admin gets one "released" notice. Leave whose hold ended another way, such as a request declined in Connecteam, isn't Released.
_Avoid_: unheld, approved leave

**Reconciliation poll**:
The scheduled listing of every Connecteam Leave request (all statuses) in a rolling window, compared with Synced leave to find new approvals, edits and cancellations. It's the path that's guaranteed to see every change. A Connecteam approval webhook only makes it look sooner, for one employee (ADR-0010).
_Avoid_: sync job, cron

**Synced leave**:
A Leave request that has an EH leave record, together with the details last sent for it (dates, times, hours, leave type), the EH employee it was sent to, and its current Round. It's what the sync compares Connecteam against to notice an edit, a rejection or a re-approval (ADR-0009).
_Avoid_: ledger entry, mapping

**Claim**:
The sync's record, written before EH is called, that one Round of a Leave request is being sent to EH. Keyed uniquely by the Connecteam request ID and Round, so only one path can send it. A Claim with no EH leave record ID means the outcome is unknown, never "not sent" (ADR-0011), unless a flag says otherwise. A flagged Claim waits for a person: the sync never acts on it again (ADR-0027).
_Avoid_: lock, reservation

**EH marker**:
The text `CT:<Connecteam request ID>#<Round>` that the sync writes into an EH leave record's notes, so it can find a record whose create response was lost. The sync also looks for it before a first create, in case the Claim was lost (ADR-0028). A safety net, not the main key, because an admin can edit notes.
_Avoid_: external ID (EH leave requests have none)

**Round**:
One EH leave record's turn in a Leave request's life. The first record is Round 1; each replacement the sync creates, after an edit or after re-approval of leave it had declined, is the next Round. One Connecteam request can have several Rounds, but only one live EH leave record at a time (ADR-0009, ADR-0011).
_Avoid_: version, attempt (a retry is not a new Round)

**Pay correction alert**:
The message to the payroll admin when a finalised pay run and Synced leave disagree: the leave changed in Connecteam after EH paid any of it (ADR-0009), or the pay run missed the leave (ADR-0022). The sync changes nothing in EH; the alert names the employee, the dates, the hours paid and the hours that should have been paid.
_Avoid_: Held leave (that's leave never sent), System alert

**System alert**:
A message to the integrator, never the client's admin, about a failure nobody at the client can fix: EH or Connecteam unreachable, a rejected API key, a bug, repeated failures. Always sent by email (ADR-0013).
_Avoid_: admin alert

**Admin alert**:
A message to the client's admin about something they can fix: Held leave, Unmapped leave, an Unmatched employee, a Pay correction alert, or a create whose outcome is unknown. Sent to a Connecteam chat channel, or by email where the client can't use Connecteam's chat API (ADR-0013).
_Avoid_: notification, System alert

**Go-live snapshot**:
The record, taken once at setup, of every Leave request in the poll window and its status at that moment. Leave already approved in it is never sent to EH automatically; a request that was pending or denied is synced as new if it's approved later, unless EH already has leave on those dates (ADR-0017). Distinct from eh-payroll-sync's Baseline.
_Avoid_: baseline (eh-payroll-sync uses it for something else), cutover list

**Pre-existing leave**:
An approved Leave request that may already be in EH from before go-live: approved in the Go-live snapshot, created before go-live but outside the snapshot's window, or overlapping leave found in EH when a snapshot request is approved later. In the leave link stage, the admin marks each one "already in EH" (linked to its EH record, then tracked as Synced leave), "send to EH" (synced as new), or "ignore". An exact single match in EH is offered as a suggestion only.
_Avoid_: legacy leave, old leave

### People

**Payroll ID**:
The cross-system match key: EH Payroll's `externalId` on an employee. It's the person's CT User ID, unless the client keeps EH's existing External IDs in a Connecteam field, in which case it's that field's value, and someone whose field is blank has none. It's the same key `eh-payroll-sync` uses, except that a blank field there means the CT User ID. It's the only way the sync matches a Connecteam user to an EH employee (ADR-0002).
_Avoid_: EH Employee ID (EH's internal number, never the match key), email match

**Unmatched employee**:
An active Connecteam user who can't be paired with exactly one EH employee, for one of these reasons:
- they have no Payroll ID, because the client's chosen field is blank
- no EH employee has their Payroll ID
- another active Connecteam user has the same Payroll ID
- more than one EH employee has it

Nothing is synced for them in either direction until an admin fixes the ID in EH or Connecteam. An archived user is never one.
_Avoid_: unknown user, orphan
