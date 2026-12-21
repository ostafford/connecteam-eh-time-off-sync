# Held leave is resolved by fixing its cause, never by overriding the Hours check

Held leave stays held until its Hours check passes. The admin gets one alert with both figures and the likely cause. They fix it at the source: the employee's personal work days and hours in Connecteam (which override the policy default, [help](https://help.connecteam.com/en/articles/6743822-creating-time-off-policies)), their work pattern in EH, or the request itself. Every Reconciliation poll re-runs the check, and the leave is sent to EH automatically once the hours agree, with a "released" notice.

There's no override to send it anyway. Whichever figure an override sent, Connecteam's deduction and EH's paid hours would disagree, which is exactly what the check exists to stop. Keying the leave into EH by hand for the sync to adopt was also rejected: it reintroduces the duplicate risk ADR-0011 closes.

## Consequences

- Before go-live, a setup report compares every mapped employee's Connecteam work hours with their EH standard hours, so mismatches are fixed before any leave is held.
- If demo test C2 shows that editing an approved request doesn't recalculate its frozen `duration`, the fix for a held request is to cancel it and raise it again after the work hours are corrected.
- An override can be added later, as a new ADR, if real use shows it's needed.
