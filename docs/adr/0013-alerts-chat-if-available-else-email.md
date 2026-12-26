# Admin alerts go to Connecteam chat where the plan allows it, otherwise email; System alerts always email

Admin alerts go to the client's admin:
- **Connecteam chat**, through a custom publisher posting to an admin channel (the `eh-payroll-sync` pattern), when the client has the Communications hub on Expert or higher.
- **Email** to an admin address otherwise.

The choice is made at setup. Connecteam's chat API is available only on the Communications hub, while the time-off API needs HR & Skills ([docs](https://developer.connecteam.com/docs/api-access), read 2026-12-21). So a client with only HR & Skills on Expert can't receive chat alerts. System alerts always go to the integrator by email, because a client's admin can't fix a bad key or a bug.

## Consequences

- Each alert is sent once per item and reason (for Held leave, once each time the reason appears: ADR-0028), and marked sent only after its send reports success. A failed send is retried or escalated, never assumed delivered (playbook: "A send reports failure in its return value"). A weekly summary lists open items: Held leave, Unmatched employees, Pay correction alerts not yet resolved.
- Retries by kind of call:
  - **Reads, and Connecteam balance writes** (which overwrite): retried with backoff, then a System alert.
  - **EH creates:** never retried (ADR-0011).
  - **EH declines:** retried with backoff. Declining an already-declined request changes nothing, but EH answers HTTP 400, not success (tested 2026-12-23, demo test E5 part A). So on a 400 the sync reads the record again: `Rejected` or `Cancelled` means it's done, anything else is a failure. Tested again through the sync's own client, 2026-12-23.
