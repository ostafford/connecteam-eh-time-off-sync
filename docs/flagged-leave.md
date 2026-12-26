# Flagged leave

A flag means the sync stopped at this leave and won't touch it again until a person does. It's logged as "A person must check this leave in EH". Alerts come with #7. Why it works this way: ADR-0027.

Run these from a clone whose `.dev.vars` is this deployment's, after `npm run deploy:config`. List every flag:

```bash
npx wrangler d1 execute DB --remote --config wrangler.built.jsonc --command "SELECT request_id, round, eh_employee_id, start_date, start_time, hours, eh_record_id, flag, flagged_at, eh_status FROM claims WHERE flag IS NOT NULL"
```

First look at the employee's leave in EH, whatever the flag. The sync's records have `CT:<request ID>#<Round>` in their notes, unless someone changed them.

| Flag | What happened | What to do |
|---|---|---|
| `refused` | EH turned it down. `eh_status` is its answer | Fix the cause, then **send it again** |
| `not_found` | No clear answer, and no record has the marker | If the leave isn't in EH, **send it again**. If it is, **save its ID** |
| `found_twice` | Two or more records have the marker | Decline the extra ones in EH, then **save the ID** of the one that's left |
| `record_taken` | The only record with the marker belongs to another request | See whose leave that record is. If this leave isn't in EH, take its marker out of that record's notes, then **send it again** |
| `not_approved` | The record is in EH but isn't approved | Find out why: someone may have declined it on purpose. If it should be paid, approve it in EH, then **save its ID** |

**Send it again.** Only when you've seen that the leave isn't in EH: this lets the sync create it once more, and a second record would be paid too. The next poll sends it if it's still approved in Connecteam, it passes every check (ADR-0028), `SEND_LEAVE` names it, and its dates are within 60 days back and 300 ahead.

```bash
npx wrangler d1 execute DB --remote --config wrangler.built.jsonc --command "DELETE FROM claims WHERE request_id = '<request ID>' AND round = <round> AND flag IN ('refused', 'not_found', 'record_taken') AND eh_record_id IS NULL"
```

**Save its ID.**

```bash
npx wrangler d1 execute DB --remote --config wrangler.built.jsonc --command "UPDATE claims SET eh_record_id = <EH leave record ID>, flag = NULL, flagged_at = NULL WHERE request_id = '<request ID>' AND round = <round> AND flag IS NOT NULL"
```

## Held as already in EH

Held leave normally needs no commands: fix the cause and the next poll sends it. `already_in_eh` is the exception. It means EH has a record with this request's marker, but the sync has no Claim for it, usually because the database was lost or replaced. List them, with the EH leave record IDs:

```bash
npx wrangler d1 execute DB --remote --config wrangler.built.jsonc --command "SELECT request_id, round, connecteam_user_id, figures, since FROM held_leave WHERE reason = 'already_in_eh' AND cleared_at IS NULL"
```

If many appear at once, don't fix them one by one: set `SEND_LEAVE` to `off` and [restore the database](https://developers.cloudflare.com/d1/reference/time-travel/) to before it was lost.

- **The leave is right in EH.** Put the Claim back, with the details from the EH record and the request. Hours are EH's. After that, the sync leaves it alone.
- **The leave was declined in EH on purpose.** Decline the request in Connecteam too.
- **The leave should be sent again.** Only once every record with the marker is `Rejected` or `Cancelled`: take the marker out of their notes. The next poll checks it as new.

```bash
npx wrangler d1 execute DB --remote --config wrangler.built.jsonc --command "INSERT INTO claims (request_id, round, connecteam_user_id, eh_employee_id, policy_type_id, leave_category_id, start_date, end_date, start_time, end_time, timezone, hours, claimed_at, eh_record_id) VALUES ('<request ID>', <round>, <CT User ID>, <EH employee ID>, '<policy type ID>', <leave category ID>, '<YYYY-MM-DD>', '<YYYY-MM-DD>', '<HH:MM:SS>', '<HH:MM:SS>', '<time zone>', <hours>, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), <EH leave record ID>)"
```

UNVERIFIED: whether EH lets anyone change the notes of a declined record.

## Held because earlier leave is unclear

`earlier_leave_unclear` means another Claim for the same employee has had no answer for 15 minutes, or has a record ID that isn't in EH's list for them. Its figures give that Claim's request ID. First let two polls pass: recovery normally settles or flags an unanswered Claim. If the hold stays, look at that Claim:

```bash
npx wrangler d1 execute DB --remote --config wrangler.built.jsonc --command "SELECT * FROM claims WHERE request_id = '<request ID>'"
```

If the ID was mistyped, find the right record in EH by its marker and correct it. The next poll checks the held leave again.

```bash
npx wrangler d1 execute DB --remote --config wrangler.built.jsonc --command "UPDATE claims SET eh_record_id = <right ID> WHERE request_id = '<request ID>' AND round = <round> AND eh_record_id = <wrong ID>"
```
