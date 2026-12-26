# Unclear creates go to a person, and sending is off unless named

ADR-0011 says a Claim comes before every create, and that a create is never repeated blindly. This settles what happens to the Claim afterwards, and what stops the leave sync paying a real client's leave before all its checks exist. Decided with the user 2026-12-25, for #8.

| EH's answer | The Claim |
|---|---|
| Created | Keeps the EH leave record's ID. Flagged `not_approved` if the record isn't approved |
| Never sent: no turn from the pace (ADR-0026) | Deleted, so a later poll starts again. Nothing reached EH, so it can't create twice |
| Refused: any 4xx except 408 | Flagged `refused`, and never sent again |
| Unclear, or the job died | Kept as it is. Recovery looks for it |

**Recovery** starts once a Claim has had no answer for 10 minutes. A create ends within 3 minutes of its Claim, so none is still on its way. It runs in the employee's own line (ADR-0024) and lists the EH leave records of the employee the leave was sent to, who may not be who the user matches now. One record with the exact EH marker gives the Claim its ID. None is flagged `not_found`, two or more `found_twice`, and one that already belongs to another Claim `record_taken`. If EH can't be read, nothing is judged.

A **flag** is for a person. The sync never acts on a flagged Claim again. [Flagged leave](../flagged-leave.md) says how to clear one.

**Sending is off unless requests are named.** The setting `SEND_LEAVE` is `off` or `only:<request IDs>`. There's deliberately no value for everything: until #21, nothing stops leave from before go-live, so the first poll would send every approved, mapped part-day request in a 360-day window that isn't held. Since #9, leave that's named must also pass every safety check (ADR-0028). With `off`, the poll still checks everything, records what's held, and counts what it could send.

**A run that can't be sure stops and judges nobody**: any list of requests or people that can't be read in full, matching that comes back `unusable`, or a bad mapping, Payroll ID setting or `SEND_LEAVE`. Recovery is queued before any of those, because it needs none of them. A failed read during the safety checks is narrower: ADR-0028 says who isn't judged.

Rejected:

- **Sending again after a 4xx.** A 429 is probably safe, but what one looks like was never tested (ADR-0026), and a lasting 400 would be sent every 5 minutes forever.
- **A separate table for Synced leave.** The Claim must already hold everything sent, in case the job dies, and a second copy could disagree with it. Synced leave is a view of the Claims.
- **A plain on/off switch.** Someone could turn it on for a client before the missing checks are built.

## Consequences

- **The poll reads both lists of people only when an unclaimed request is leave the sync handles.** One that stays Unmatched, or isn't switched on, does that on every poll. The worst case is in ADR-0025 and ADR-0026.
- **Skipped requests, like Held leave, are a record for people, never an input.** Each poll decides again from fresh data, so fixing the cause is enough. The time a reason was first seen only moves when the reason changes, so #7 can alert once per request and reason.
- **#21 replaces `SEND_LEAVE`.** Until then, no client goes live. #9's checks are built, and work with it.
- **Logs name requests, not people.** The CT User ID can be the Payroll ID (ADR-0002), so it's left out too. Workers traces are off for the same reason: they record calls with their URLs, which hold it. That was read in Cloudflare's docs 2026-12-25, not seen in a real trace.
- **Losing the D1 database loses every Claim.** Demo test C6 (2026-12-25) showed the sync would then create leave again. Since #9 it looks for the EH marker first, and holds any request whose leave is already in EH (ADR-0028). That fails if someone removed the marker and the leave was declined or moved to other dates. So still set `SEND_LEAVE` to `off` before replacing or resetting the database. [Flagged leave](../flagged-leave.md) says how to put a lost Claim back.
- **A job that dies between its Claim and its call ends as `not_found`**, although nothing was sent. We accept that: a person looks, and nobody is paid twice.
