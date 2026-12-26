# One shared count of Connecteam calls, and one layer of retries

Connecteam limits calls for the whole account: 200 a minute and 20,000 a day on Enterprise, the plan the user and their clients will be on (decided 2026-12-23). Employees' jobs run at the same time in separate Durable Objects (ADR-0024), so no single job can see the total.

One more Durable Object, `CallAllowance`, counts for all of them. The Connecteam client asks it before every attempt and passes on the limits in each response's headers, so calls made by other integrations count too.

- **Near a limit, balance work stops first**, with 25% of the minute or day left. Leave work, including the Reconciliation poll, carries on until 5% is left. Leave reaches pay; a late Mirrored balance is put right by the next Balance sync.
- **Minute used up:** the call waits for the next clock minute. **Day used up:** no call is made, and the result says to come back after midnight UTC.
- **One layer retries.** By default the client tries 3 times, about 1 s and then 4 s apart. A job on the balance-sync queue uses 1 attempt and leaves retrying to the queue: 3 attempts on each of its 6 deliveries would make 18.
- **Every attempt has a 15-second timeout**, the counter has 5 seconds to answer, and a client method takes about 2 minutes at most, every page and wait included. A list that needs longer fails.

Rejected:

- **Reading the headers in each client, with no shared count.** Many jobs can start before any of them has a response to read.
- **Cloudflare's rate-limit binding.** It's approximate, counts separately in each Cloudflare location, and has no daily period ([docs](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/), read 2026-12-23).
- **Running one job at a time.** One slow employee would hold up everyone (ADR-0024).

## How many calls a day

Assumes 6 requests per employee in the poll window at 100 a page, 288 polls a day, 3 mapped leave types, balances read 100 employees a call, with every one rewritten by both a daily sync and one pay run, and about 50 other calls.

| Employees | Poll | Balances | Total |
|---|---|---|---|
| 50 | 864 | 306 | about 1,200 |
| 200 | 3,456 | 1,212 | about 4,700 |
| 500 | 8,640 | 3,030 | about 11,700 |

Matching (#8) adds to the poll only when a request needs it: for 500 employees, two more calls a poll at worst, about 600 a day, which makes the total about 12,300. A create job makes about 3 calls. While any leave is held, every poll needs matching, so expect the worst case (#9). A create job makes its 3 or so calls again for each further request it sends. Held leave gets no job of its own: at 3 calls each, 100 people on hold would use about 86,000 a day (ADR-0028).

All fit Enterprise. Expert (100 a minute, 10,000 a day) suits up to about 300 employees. The Small Business Plan (100 a day) can't run the poll at all.

## Consequences

- **One object handles every call.** That's safe at this size: Connecteam's 200 calls a minute is far below the 1,000 requests a second one object can take ([docs](https://developers.cloudflare.com/durable-objects/platform/limits/)).
- **If the counter can't be reached, no call is made**, and the result is retryable.
- **The limits aren't settings.** The count starts at Enterprise's and takes the real ones from the first response.
- **The balance-sync queue needs a cap on how many jobs run at once (#10).** Otherwise a big sync's jobs can use up their queue retries while waiting for the minute.
- **Balance reads should be in bulk (#10):** one call covers 100 named employees.
