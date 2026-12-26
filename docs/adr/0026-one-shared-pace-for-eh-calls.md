# One shared pace for EH calls, and a create that says whether it happened

EH allows "5 requests per second per API key per IP address" ([docs](https://api.keypay.com.au/australia/guides/Usage.html), read 2026-12-23). Employees' jobs run at the same time in separate Durable Objects (ADR-0024), so no single job can see how many calls are going out.

One more Durable Object, `EhCallPace`, gives every EH call a turn, whichever job makes it. Turns are 250 ms apart, so 4 a second at most. The fifth is left spare because calls can bunch up on their way to EH.

- **Balance work books turns up to 5 seconds ahead, leave work up to 30.** A job turned away asks again a little later. So a big Balance sync can't hold up leave for long.
- **It's separate from `CallAllowance` (ADR-0025).** That one says whether any of a minute or a day is left. EH has no minute or daily limit that we know of, and the question is when to call, not whether.
- **After a 429**, no new turn starts before EH's reset time, kept between a second and a minute away, or for a second if EH gives none. Turns already given go ahead.

What happens when a call fails depends on what it does:

- **Reads and declines retry in one layer**, as in ADR-0025: 3 tries, about 1 s and then 4 s apart, or 1 try in a job whose queue retries it. After a 400, a decline reads the record again (ADR-0013).
- **A create is sent once** (ADR-0011) and returns one of three outcomes:
  - `created`, with the record.
  - `not_created`: EH turned it down (any 4xx except 408), or it was never sent. Nothing is in EH.
  - `unknown`: a timeout, a dropped connection, a 5xx, a 408, a redirect, or a success the client can't read. It may be in EH, so the caller looks for the EH marker.
- **Every attempt has a timeout**: 15 seconds, or 30 for a create, because giving up on one leaves its outcome unknown. The pace has 5 seconds to answer. A client method takes about 2 minutes at most, plus the 30 seconds for a create.

Rejected:

- **Trusting the response headers.** They count each URL path separately: four calls in one second to four paths each showed 4 left (tested 2026-12-23). The docs say per key. We follow the stricter one.
- **Relying on "per IP address".** We don't control which addresses a Worker calls from.
- **Cloudflare's rate-limit binding.** It's approximate and counts separately in each Cloudflare location (ADR-0025).
- **Extending `CallAllowance`.** Its minutes, days and headers are Connecteam's. One class would hold two unrelated sets of rules.

## Consequences

- **4 calls a second is 240 a minute.** One read for each of 500 employees takes about 2 minutes, and more for each extra read. The Reconciliation poll (#8) and the Balance sync (#10) must be planned around that, with a cap on how many balance jobs run at once. For the poll (decided 2026-12-25): it reads EH's employees only when a request needs matching, 6 calls for 500 employees, so about 1,700 a day at worst. A create job made about 7 calls before the safety checks.
- **The checks for unsafe leave add to both (decided 2026-12-26, ADR-0028).** A poll makes 3 more calls for each person with unsent leave (records, one date's estimate, balances), plus the list of pay runs and one call per draft. For 500 employees and 2 drafts, and at best speed:

  | People with unsent leave | Calls a poll | Time |
  |---|---|---|
  | None | 0 to 6 | under 2 s |
  | 20 | 69 | 17 s |
  | 100 | 309 | 77 s |
  | 200 (the most a poll checks) | 609 | about 2.5 minutes |

  A create job makes about 13 calls, and as many again for each further request, because each is checked on fresh reads. The list of pay runs takes one more call for every 100 of them.
- **If the pace can't be reached, no call is made**: reads and declines are retryable, and a create is `not_created`.
- **It limits when calls start, not when they arrive.** If several answers from the pace are held up and arrive together, those calls can go over 5 in one second. EH then answers 429, which is handled like any other.
- **Another integration should use its own API key.** Calls made with ours don't show up in the pace.
- UNVERIFIED: what a 429 looks like. EH's docs don't say, and we didn't cause one on purpose. Treating it as "not created" rests on what the status means, not on a test.
