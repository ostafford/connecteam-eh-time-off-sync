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

**Send it again.** Only when you've seen that the leave isn't in EH: this lets the sync create it once more, and a second record would be paid too. The next poll sends it if it's still approved in Connecteam, `SEND_LEAVE` names it, and its dates are within 60 days back and 300 ahead.

```bash
npx wrangler d1 execute DB --remote --config wrangler.built.jsonc --command "DELETE FROM claims WHERE request_id = '<request ID>' AND round = <round> AND flag IN ('refused', 'not_found', 'record_taken') AND eh_record_id IS NULL"
```

**Save its ID.**

```bash
npx wrangler d1 execute DB --remote --config wrangler.built.jsonc --command "UPDATE claims SET eh_record_id = <EH leave record ID>, flag = NULL, flagged_at = NULL WHERE request_id = '<request ID>' AND round = <round> AND flag IS NOT NULL"
```
