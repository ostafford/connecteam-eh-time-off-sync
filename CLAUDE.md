# Connecteam Integration Playbook

Standing knowledge for any bespoke Connecteam integration built under this directory (see `sch_import/` for the first full build). Applies whenever a project here calls Connecteam's Open API and self-hosts on Cloudflare Workers.

## Shape every integration into two pieces

Split by call volume, not by feature:

- **Light piece** — receives a webhook, makes ~0-1 outbound calls, responds. Runs on the Workers Free plan forever, plain `fetch()`, no queue needed.
- **Write-heavy piece** — loops and calls the third-party API many times per run (once per record written). Needs the Workers **Paid plan** and a **Queue consumer** from day one, not as an afterthought.

The line between them: does one trigger make more than a handful of outbound API calls? If yes, it's the write-heavy shape.

## Cloudflare gotchas, write-heavy shape

**Subrequest cap.** Free plan allows 50 outbound `fetch()` calls per invocation; Paid allows 10,000. A record-per-call integration (write one Time Activity per row, say) blows past 50 on any real dataset. Symptom: `Too many subrequests by single Worker invocation`. Fix: Paid plan, always, for this shape.

**Same-zone `fetch()` 404.** A Worker calling another Worker's own `*.workers.dev` URL via plain `fetch()` gets a 404 — only an external client can reach that URL normally (Cloudflare error 1042: same-zone traffic gets special-cased unless told otherwise). Fix: add `"compatibility_flags": ["global_fetch_strictly_public"]` to the *calling* Worker's `wrangler.jsonc`. (Alternative: a Service Binding — faster, but pins both Workers to the same Cloudflare account forever, which breaks a client-configurable endpoint.)

**Never auto-retry a non-idempotent write.** A Queue consumer's default retry re-runs the whole message from scratch. If the work writes real records and has no way to know which ones already succeeded from a prior attempt, a retry after a partial failure *duplicates* those records instead of finishing them. Set `"max_retries": 0` on any queue consumer that writes third-party data, and make the failure path notify the human directly (chat message, email — whatever the integration's equivalent of "surface it" is) instead of trusting a silent retry to fix itself.

**Exception:** retries are fine when *every* side effect of the job is safe to repeat. That means the third-party write is an upsert keyed by a stable ID (so a re-run updates instead of duplicating), and every human-facing message is marked as sent *before* it goes out (so a re-run skips it). Then keep a small `max_retries` for transient faults, still dead-letter to a human alert, and record an ADR that lists every side effect and why it's safe. Example: EH_Webhook's ADR-0007.

**Give retries a backoff, sized to the de-dup window.** Cloudflare's default retry delay is zero: a plain `message.retry()` comes back in the next batch, so every retry can burn within seconds of a blip. Pass `message.retry({ delaySeconds })`, growing with `message.attempts` (starts at 1; `max_retries: N` means N+1 deliveries). Setting it in code keeps `wrangler.jsonc` untouched. Size the total window to span a realistic outage *and* finish well inside the shortest "already sent" claim window, so a late retry still finds its claims held. Pin both bounds in a test that reads `max_retries` from `wrangler.jsonc`. Example: EH_Webhook's `retryDelaySeconds` (30 s doubling to 8 min, ~15.5 min total against a 1 h claim). Testing note: that package is now `@cloudflare/vitest-plugin`; use it for new work (checked 2026-12-23: the old name gets no more updates). `@cloudflare/vitest-pool-workers` 0.22's test `MessageBatch` drops `retry()` options from `getQueueResult`; spy on the message's `retry` to assert the delay.

**Tearing down: detach queue consumers first.** Deleting the Worker leaves its D1 database and queues behind, and a re-run that finds an existing database reuses it, so a reset means deleting each resource. Cloudflare enforces the order: it refuses to delete a Worker that is still a queue consumer ("Cannot delete this Worker as it is a consumer for a Queue", code 10064), and refuses to delete a queue that is another consumer's dead-letter queue (code 11005). Run `wrangler queues consumer remove <queue> <worker>` for every consumed queue, then `wrangler delete <worker>`, then `wrangler queues delete`, then `wrangler d1 delete`. Verified on throwaway resources 2026-10-04; EH_Webhook's RUNBOOK "Tearing down / starting over" has the full list, and a test there keeps it matched to `wrangler.jsonc`.

## Cloudflare gotchas, any shape

**Keep each deployment's values in a git-ignored file; the tracked `wrangler.jsonc` stays a blank template.** Values the wizard wrote into the tracked file (D1 `database_id`, client IDs in `vars`) were silently reset to the template's blanks by ordinary git use (a branch switch, a discard, a pull), and the next plain `wrangler deploy` pushes blank vars and a dead database id to the live Worker: it deploys cleanly and then quietly does nothing. Keep them in `.dev.vars` and deploy through a script that builds the config from template + `.dev.vars` and checks it before anything changes: every required value present, the database on the logged-in account, the same database as the live Worker. Give the template a non-UUID `database_id` placeholder so a raw deploy fails up front. Remote D1 commands (`migrations`, `export`, `execute`) and `secret put` resolve the database or Worker through the config too, so they take the built config as well. Example: EH_Webhook's `scripts/deploy-config.ts` and RUNBOOK §5 "Where the deployment's values live" (found 2026-10-08).

**The same goes for any per-client data file, not only config values.** A client's tuned field map (or the setup choices behind it) that the repo also tracks breaks the update path: a client who commits theirs splits their history from upstream, and every later `git pull --ff-only` refuses. Git-ignore it, have `npm install` copy in a placeholder when it's missing so a build-time import still compiles, point the tests at a fixed fixture instead of the clone's own copy, and have the deploy check refuse a file that is missing, invalid, or still the placeholder (a valid placeholder would deploy and then quietly do nothing). Tell clients to back these files up with `.dev.vars`, since none of them is on GitHub. Example: EH_Webhook's `clients/self/field-map.json` and `field-picks.json`, `scripts/ensure-field-map.mjs`, and `checkDeployableFieldMap` (#147, 2026-11-05).

## Research against the demo account

`int_MCP` answers "can Connecteam's API do X?" by testing live against the demo account, using a key in the git-ignored `~/IDP/.research.env` (template: `.research.env.example`). Its rules (pre-approved writes, what to ask about first, cleanup, labelling claims as tested or docs-only) are in `int_MCP/CLAUDE.md`. That key is for research only: never copy it into a project's `.dev.vars`, which a project fills in deliberately for its own deployment.

**Exception for `connecteam-eh-time-off-sync` (2026-12-23):** its work runs in Claude Code cloud sessions, which can't read `~/IDP/.research.env`. The Connecteam demo key and the test EH Payroll key are saved as network secrets on that repo's cloud environment, and the proxy adds them to requests; send calls without an auth header. Demo and test keys only, never a client's.

## Connecteam gotchas

**A send reports failure in its return value.** EH_Webhook's `ConnecteamClient` (the wrapper to reuse here) resolves `sendDirectMessage` / `sendChannelMessage` to `{ outcome: "ok" | "retryable" | "error" }` on a rate limit, 5xx or timeout instead of throwing, as any result-object wrapper does, so the code path after an unchecked `await send()` treats a lost message as delivered. Check every send's `outcome`, and write any "done" state tied to it (a de-dup claim, a "last sent" marker, a `resolved` status) only after the send reports `ok`, or release it on failure. Then surface the failure: retry the job, log it, or return an error to the caller. EH_Webhook found this unchecked in four places (#89, #94).

**The "Deploy to Cloudflare" button can't resolve a monorepo workspace dependency.** It installs from the linked subdirectory in isolation — no sibling packages present, and a private (`"private": true`) workspace package isn't on npm for it to fetch instead. Two symptoms, two independent fixes, both needed together:
- The button's `npm install` step will hard-fail if the workspace dependency sits in `dependencies`/`devDependencies` (npm tries to fetch it from the registry, 404s, aborts). Declare it under `optionalDependencies` instead — npm skips an unresolvable optional dependency without failing the install. (Verified: this only helps if it's genuinely unneeded at runtime by whatever `main` points at — see next.)
- Even once install succeeds, the deployed Worker still needs that dependency's code physically present, and `main` pointing at live TS source (`src/index.ts`) won't have it. Point `main` at a committed, pre-bundled single-file output instead (e.g. `release/index.js`, generated via `wrangler deploy <entry> --dry-run --outdir=<dir>`, which fully inlines workspace imports with zero external references left). Add an explicit `bundle` npm script to regenerate it, and run it (and commit the result) after any change to the shared package or this Worker's own source — nothing catches a forgotten regeneration automatically. Local iteration (`wrangler dev`) should pass the live entry point positionally (`wrangler dev src/index.ts`) so it isn't stuck bundling the stale committed snapshot.

## Agent skills

### Issue tracker

Issues live in this repo's GitHub Issues, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default label strings: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `CONTEXT.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.
