# One employee at a time: a Durable Object per employee, with its own waiting line

Each employee's work runs in their own Durable Object, named by Connecteam user ID, and the object's code keeps a waiting line so one job finishes before the next starts. Two queues feed it: one for creating EH leave records, which never retries, and one for the Balance sync, which does. ADR-0015 left this choice to the build.

Two facts led here (Cloudflare docs read 2026-12-23):

- **Retries are set per queue** ([docs](https://developers.cloudflare.com/queues/configuration/configure-queues/)). A create must never retry (ADR-0011) and a balance write should (ADR-0013), so they need separate queues. One queue's settings can't keep an employee's jobs apart across both, so something behind the queues has to.
- **A Durable Object alone doesn't do it.** While it waits on an outside API call, it starts the next request ([docs](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)). Tested here too: without the waiting line, three jobs for one employee all overlapped.

Rejected:

- **One queue with one consumer at a time.** It has one retry setting for both kinds of job, and one slow employee holds up everyone.
- **`blockConcurrencyWhile`, the object's built-in lock.** It resets the object after 30 seconds ([docs](https://developers.cloudflare.com/durable-objects/api/state/)), so a slow EH call could cut a create off partway.
- **A lock row in D1.** A crash leaves the lock held, so it needs an expiry, and an expiry can let two jobs overlap.

## Consequences

- **At most five create jobs run at once** (`max_concurrency`, decided 2026-12-25), because each reads both lists of people.
- **Jobs don't overlap, but their order isn't promised.** The Queues docs give no delivery order. Each job reads the current state when it starts instead of trusting its message.
- **The Claim is still what prevents a double create.** A queue can deliver a message twice, even with `max_retries: 0` ([docs](https://developers.cloudflare.com/queues/reference/delivery-guarantees/)). The waiting line only stops overlap.
- **The line is in memory, so a restart or a deploy can lose it.** Waiting jobs then fail back to their queues. Balance syncs retry. A lost create isn't retried, so the Reconciliation poll queues any approved leave that has no Claim and is safe to send (ADR-0028), and any employee whose Claim has had no answer for 10 minutes (ADR-0027). A create cut off partway is a Claim with an unknown outcome (ADR-0011).
- **A job that never ends blocks that employee.** Every outside call made in a job needs a timeout.
- **Different employees run at the same time.** The object doesn't limit the total call rate. The Connecteam and EH clients must stay inside the rate limits (ADR-0010).
- **Retrying the balance-sync queue is safe only while everything in that job can be repeated.** Its one planned effect is overwriting Mirrored balances. Anything added to that job has to pass the same test. EH declines (ADR-0013) may retry too, but they aren't on either queue yet.
- **Failures are only logged for now:** a failed create, and a Balance sync that has used up its retries. The alerts they need (ADR-0011, ADR-0013) come with the alerting, create and balance work, along with a dead-letter queue if that work needs one.
