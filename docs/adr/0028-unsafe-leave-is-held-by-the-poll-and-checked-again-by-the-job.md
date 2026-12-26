# Unsafe leave is held by the poll, and checked again by the job

ADR-0004, 0018, 0021 and 0023 say which leave is unsafe to send. This settles where the checks run, what a hold records, and what happens when something is unclear. Decided with the user 2026-12-26, for #9.

**One set of checks runs in two places.** The Reconciliation poll checks every unsent request and records what's held. It queues a job only for people with leave that passes and is switched on. The job reads both systems again and runs the same checks just before each Claim. Only the job sends, so the poll's answer never pays anyone.

**Every check runs, and every reason is recorded**, so the admin can fix them all at once. The exception is a request whose own hours can't be right: there's nothing to compare with EH until that's fixed.

**Skipped or held.** Skipped means it isn't leave the sync sends: Unmapped, archived, Unmatched, all-day, or more than one date. Held means the sync would send it, but something about the leave is wrong. Skipped is decided first.

**What counts as unclear, and what it does:**

| Found | Result |
|---|---|
| EH answers, and has no balance, or no hours for the day | Held |
| A read fails or is partial: records, estimate or balance | That person isn't judged. Nothing is sent, and their holds stay as they were |
| The pay runs, or any draft's leave, can't be read | Nobody is judged against EH |
| Another Claim for the employee is unanswered, or its record isn't in EH's list | Their other leave waits. After 15 minutes it's held, so a person is told |
| Another Claim for the employee is flagged | Doesn't matter: each check reads EH's own list, which shows any leave that arrived |
| A record has this request's EH marker for this Round, but there's no Claim | Held, even if it's `Rejected` or `Cancelled`: someone may have declined it on purpose |
| The same for another Round | Held only while that record is live |

**The sync knows its own records by the ID on the Claim**, never by the EH marker, which anyone can copy. A record it can't prove is its own counts as someone else's, so it holds.

**Order of reading: leave records, then pay runs, then the balance.** Leave moves from the first to the second when it's applied to a draft, and out of the third when that's finalised. Read this way round, leave that moves in between is counted twice and holds. The other way round it would be missed.

**A hold is a record, never an input.** There's one row for each request, Round and reason. `since` moves only when the reason clears and comes back, so those four together name one alert. Changed figures update the row and don't make a new alert. "Released" isn't stored: it's leave that has a hold and is now in EH. So a re-run can't make a second alert or notice.

Rejected:

- **A job for every held person on every poll.** For 100 people that's about 86,000 Connecteam calls a day against a limit of 20,000, and over 5 minutes of EH calls for each 5-minute poll.
- **Checking only in the poll.** Two requests could both pass against the same hours, and anything entered in EH since would be missed.
- **Recording only the first reason.** The admin would fix one and then be told of the next.
- **Adopting a record found by its marker when there's no Claim.** The request may have been edited since, and the sync would then compare against details it never sent.

## Consequences

- **A poll checks 200 people at most.** With more, the turn moves on each poll, and the log says how many were left. The calls are in ADR-0026.
- **When only some of a person's leave fits, the earliest date is sent first.** The poll checks each request as if those before it are already sent, so a hold's figures can include leave that's waiting to be sent. Leave that `SEND_LEAVE` doesn't name goes last.
- **A person who can't be read again and again is only logged**, with the request's ID, until #7 can send a System alert.
- **Losing the database no longer pays leave twice while the EH marker is there.** Every request already in EH is held instead (ADR-0027).
- **The marker is looked for on the employee the user matches now.** If their External ID moved after the database was lost, it isn't found.
- **Two short gaps are accepted**, each a second or so in the busiest case. If a draft pay run is deleted between reading the records and the pay runs, its leave is in neither, and the balance looks too high. The same happens if EH lets a finalised pay run be reopened (UNVERIFIED) between reading the pay runs and the balance.
- **A poll that takes over 5 minutes can put back a hold that a newer poll found was fixed.** The next poll clears it, and no pay is affected, but #7 could send one false alert. The cap of 200 people keeps polls shorter than that.
- **An employee's other leave can be held by a wrong Claim**, one whose record isn't in EH's list. A person has to correct it: [Flagged leave](../flagged-leave.md).
- **A held request that leaves the poll window stays held** and is no longer checked. `checked_at` shows it.
- **For later tickets:** #11 passes the next Round to the same checks. #14 has to add its own hours rule, and record on the Claim that leave is all-day, because the overlap exception assumes every Claim is part-day.
- UNVERIFIED: whether EH's list shows a record the moment it's created. If it doesn't, the person's next request waits.
