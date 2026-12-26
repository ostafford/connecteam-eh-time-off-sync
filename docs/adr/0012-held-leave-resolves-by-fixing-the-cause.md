# Held leave is resolved by fixing its cause, never by overriding the Hours check

Held leave stays held until it passes every check: hours (ADR-0004), end date (ADR-0018), EH balance (ADR-0021), overlap (ADR-0023), and two about what's already in EH (ADR-0028). The rest of this record describes an hours mismatch; the others work the same way, except that leave whose Claim was lost may need its Claim put back by hand. The admin gets one alert for each reason, with its figures and the likely cause. They fix it at the source: the employee's personal work days and hours in Connecteam (which override the policy default, [help](https://help.connecteam.com/en/articles/6743822-creating-time-off-policies)), their work pattern in EH, or the request itself. Every Reconciliation poll re-runs the check, and the leave is sent to EH automatically once the hours agree, with a "released" notice.

There's no override to send it anyway. Whichever figure an override sent, Connecteam's deduction and EH's paid hours would disagree, which is exactly what the check exists to stop. Keying the leave into EH by hand for the sync to adopt was also rejected: it reintroduces the duplicate risk ADR-0011 closes.

## Consequences

- Before go-live, a setup report compares every mapped employee's Connecteam work hours with their EH standard hours, so mismatches are fixed before any leave is held.
- **Correcting work hours isn't enough on its own for a request that's already approved.** Connecteam's help says approved requests "keep their original hours, even if you change an employee's schedule later" ([help](https://help.connecteam.com/en/articles/6743822-creating-time-off-policies), read 2026-12-22). The request's `duration` has to be recalculated too, or the leave stays held.
- **How to recalculate it:** an admin editing a part-day request's times recalculates `duration` (tested 2026-12-22, demo test C2). UNVERIFIED for all-day requests: whether an edit, or a decline and re-approval, picks up the corrected work hours (demo test C5). The held-leave alert must tell the admin the step that works, so its wording waits for C5.
- An override can be added later, as a new ADR, if real use shows it's needed.
