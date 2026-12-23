# Runs on Cloudflare Workers Paid, in the client's own account

Each deployment runs on Cloudflare Workers Paid in the client's own account:
- Cron Triggers for the 5-minute Reconciliation poll and the daily Balance sync
- one Worker endpoint for the Connecteam and EH Payroll webhooks
- Queues for per-employee work, one employee at a time (ADR-0024)
- D1 for Claims, Synced leave and alert state

We chose this because a single poll pages through every Connecteam request and then calls EH for each changed employee. That's well past Workers Free's 50 outbound requests per run; Paid allows 10,000 by default ([limits](https://developers.cloudflare.com/workers/platform/limits/), read 2026-12-21). It's also the same stack, playbook, deploy scripts and teardown order as `eh-payroll-sync`. Cron Triggers can fire every minute ([docs](https://developers.cloudflare.com/workers/configuration/cron-triggers/)).

Rejected: Workers Free (the request limit); another host (it would lose the playbook and the reuse of `eh-payroll-sync`).

## Consequences

- The client pays the Workers Paid minimum of US$5 a month per account ([pricing](https://developers.cloudflare.com/workers/platform/pricing/)).
- The step that creates EH leave records runs with `max_retries: 0` (ADR-0011). Consumers whose every effect is safe to repeat (balance writes, declines) may retry with backoff, as the playbook's exception allows, recorded in their own ADR.
- How work is kept to one employee at a time (a single-consumer Queue or a Durable Object per employee) was left to the build: ADR-0024 chose a Durable Object per employee, fed by two queues.
