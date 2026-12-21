# A reusable template, deployed once per client into the client's own account

The leave sync is a reusable template, like `eh-payroll-sync`. Each client gets their own deployment in their own Cloudflare account, holding only their own keys and data. Every client-specific value is config, never code: API keys, EH `businessId`, the Leave type mapping, the Payroll ID field, the alert channel and admin addresses. It stays separate from `eh-payroll-sync`, even for clients who run both.

Rejected:
- **A feature inside `eh-payroll-sync`.** It would tie the onboarding sync to the riskier leave sync, so a fault in one could stop the other, and leave-only clients would carry onboarding.
- **A one-off for this client.** The next client would mean rework.
- **One hosted service for many clients.** It would hold every client's payroll API key in one place.

## Consequences

- The playbook's per-client rules apply from day one. Deployment values and the mapping file are git-ignored. A deploy script builds the config and refuses missing, invalid or placeholder values.
- Code shared with `eh-payroll-sync` (such as `ConnecteamClient`) is copied or vendored, not taken as a workspace dependency. The playbook notes that the "Deploy to Cloudflare" button can't resolve a monorepo workspace dependency.
