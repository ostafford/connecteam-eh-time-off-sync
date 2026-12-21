# Least-privilege auth: scoped Connecteam OAuth, a dedicated EH user, Worker secrets

- **Connecteam:** an OAuth 2.0 client-credentials app, not an `X-API-KEY` ([docs](https://developer.connecteam.com/docs/oauth-20), read 2026-12-21). Its scopes are only `users.read`, `time_off.read` and `time_off.write`, plus `chat.write` and `publishers.read` when Admin alerts go to chat. Scopes can't be edited after the app is created, so the setup checklist fixes them first. Tokens last 24 hours and are renewed before they expire. The webhook is registered once at setup with a separate, short-lived credential that has `settings.write`, so the running Worker never holds it.
- **EH Payroll:** the API key (basic auth, key as the username, per the AU OpenAPI spec, https://api.keypay.com.au/swagger-au.json) of a dedicated EH user named for the integration. Everything it writes shows up in EH as the integration, not as a person.
- **Secrets:** Worker secrets, set through the deploy script that builds the config, as the playbook describes. Webhook secrets are random for each deployment. Nothing goes in git; `.dev.vars` stays git-ignored. The runbook covers rotating each secret.

Rejected: a full-access Connecteam API key, and an admin's personal EH key. A leaked key then reaches more, and EH's audit would show leave created by a person who didn't create it.

## Consequences

- UNVERIFIED (demo test E6): whether an EH Payroll user's role can be limited to what the sync needs (employees read, leave read/write, pay runs read, webhook registration).
- UNVERIFIED (demo test E4): how EH signs webhook deliveries with the registration's `secret`.
