# Match employees on Payroll ID only, never on email

The sync pairs a Connecteam user with an EH Payroll employee only when EH's `externalId` equals that user's Payroll ID: their CT User ID, or a Connecteam field the client chose at setup. Anyone without a unique match is an Unmatched employee. Nothing is synced for them, no balance pushed and no leave created, and an admin is alerted. This deliberately departs from `eh-payroll-sync`, which falls back to email for the first match. Here a wrong match writes leave into another person's pay, so a missed sync, which is visible and fixable, beats a silent mis-pay. Emails get reused and changed. Names collide.

## The rules (decided 2026-12-24, #6)

- **The client's choice is required.** `PAYROLL_ID_SOURCE` is `ct-user-id`, or `custom-field:<ID>` for one Connecteam text field. A missing or invalid value is refused at deploy, never taken as the CT User ID.
- **A blank field means unmatched.** This differs from `eh-payroll-sync` (its ADR-0011), which falls back to that person's CT User ID. A fallback would change the key from person to person without a word, and if EH's older IDs happen to include someone's CT User ID, their leave would go to another person.
- **Capital letters and spaces around an ID are ignored, on both sides. Leading zeros count.** EH's own External ID lookup also ignores capitals and a trailing space, but counts a leading one (tested in `eh-payroll-sync`). Counting it here would only cause a mismatch nobody can see.
- **A Payroll ID must be the only one on both sides.** If two active Connecteam users share one, neither is matched. If two EH employees share one, nobody is matched to either.
- **That includes someone rehired whose old EH record still has their External ID.** Picking the record that hasn't ended would usually be right. But if the ID was typed on the wrong person's record, it would pay leave to them. The admin clears the old record's External ID instead.
- **Archived Connecteam users are left out.** They aren't Unmatched employees, and they don't block an active user who has the same Payroll ID.
- **An EH employee's status never affects matching.** `Terminated` can mean an end date weeks away, so whoever uses the match checks the end date (ADR-0018).
- **Input that can't be right stops the run**, instead of making everyone an Unmatched employee: a failed read, an empty list, a chosen field that isn't text, or one that no active user has filled in.

## Consequences

- **A client who runs both syncs with a chosen field has one more step for each new hire.** `eh-payroll-sync` gives a new hire whose field is blank their CT User ID as External ID. They stay unmatched here until an admin types that ID into the field.
- **Many people can be unmatched at once.** In the demo account it's 94 of 104 active users, because they have no EH employee at all. The alerts (#7) should group them, and need a way to say someone isn't in EH on purpose.
- **A match can change when an admin changes an ID.** Synced leave should keep the EH employee ID it was sent to (#8), so a later edit goes to the same record.
- UNVERIFIED (demo test E7): whether EH lets two employees share an External ID, and whether it can be cleared on a terminated employee, which the rehire fix needs.
- UNVERIFIED (demo test E6): what EH lists for an API key whose user can't see every employee. If it leaves people out without an error, they look unmatched, and a duplicate could be missed.

- Before go-live, a one-off setup report lists every Connecteam user without a unique EH match, and every match whose emails disagree, so the admin can fix the External IDs in EH. The email check is a warning only. It never creates or blocks a match.
- The lookup is `GET /api/v2/business/{businessId}/employee/unstructured/externalid/{externalId}`, or one bulk `GET /api/v2/business/{businessId}/employee/details`, which returns `id`, `externalId` and `emailAddress` (AU OpenAPI spec, https://api.keypay.com.au/swagger-au.json, read 2026-12-21).
- **Changed 2026-12-23 (#4):** the client looks employees up with one bulk `GET /api/v2/business/{businessId}/employee/unstructured` and `$select`, instead of either call above. It asks only for the fields the sync uses, while the other two send addresses and more. It doesn't ask for `emailAddress` yet, so the setup report's email check will need that field added.
