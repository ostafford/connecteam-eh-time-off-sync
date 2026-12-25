# Least-privilege auth: a Connecteam API key, a dedicated EH user, Worker secrets

- **Connecteam:** an `X-API-KEY`, one made for this integration only. Changed 2026-12-23, by the user's decision: this was an OAuth 2.0 client-credentials app limited to `users.read`, `time_off.read` and `time_off.write`.
- **EH Payroll:** the API key (basic auth, key as the username, per the AU OpenAPI spec, https://api.keypay.com.au/swagger-au.json) of a dedicated EH user named for the integration. Everything it writes shows up in EH as the integration, not as a person.
- **Secrets:** Worker secrets, set through the deploy script that builds the config, as the playbook describes. Webhook secrets are random for each deployment. Nothing goes in git; `.dev.vars` stays git-ignored. The runbook covers rotating each secret.
- **The setup checks' copy (decided 2026-12-24):** the checks on the Leave type mapping and, since #6, the Payroll ID field run on the person's computer before a deploy and can't read a Worker's secrets, so both API keys are also in `.dev.vars`. They only read, and never print a key or put one in the built config. In a cloud session whose proxy adds the keys, any text in their place works (tested in both systems). Since #8, `npm run deploy` also uploads them.
- **How the keys reach the Worker (decided 2026-12-25):** the deploy script passes them to `wrangler deploy --secrets-file /dev/stdin` as JSON on standard input, so they're never on a command line, in the logs or in the built config. A missing key stops the deploy before anything changes, and the message names the key only. It needs macOS or Linux. Tested with made-up keys in a dry run only: a real upload can't be tested in a cloud session.

Rejected: an admin's personal EH key. EH's audit would show leave created by a person who didn't create it.

## Consequences

- **The Connecteam key isn't limited to what the sync needs.** OAuth scopes would have limited it; if the key leaks, whoever has it can reach whatever the API key can. The running Worker also holds a key that could change webhook settings, which the OAuth design avoided. In return there's no token to renew or share between jobs.
- UNVERIFIED (demo test E6): whether an EH Payroll user's role can be limited to what the sync needs (employees read, leave read/write, pay runs read, webhook registration).
- UNVERIFIED (demo test E4): how EH signs webhook deliveries with the registration's `secret`.
