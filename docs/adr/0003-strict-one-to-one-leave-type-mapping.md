# Leave types map strictly one-to-one, configured per client

Each synced Connecteam time-off policy type maps to exactly one EH leave category, and no EH category is used twice. The mapping is per-client config, set at setup and never inferred from names. Many-to-one was rejected. Connecteam keeps and deducts a separate balance per policy type ([docs](https://developer.connecteam.com/docs/time-off-policies-balances)), so mirroring one EH balance onto two types lets an employee book the same hours twice. Name matching was rejected because it guesses which category gets paid.

## Consequences

- An approved request in an unmapped Connecteam type (Unmapped leave) is never sent to EH. It raises an admin alert instead. Balances of unmapped EH categories are not mirrored.
- Like the other per-client data files in the playbook, the mapping file is git-ignored, gets a placeholder on install, and is refused at deploy if it's missing, invalid, a placeholder, or maps any EH category twice.
- **EH categories with an untracked balance can't be mapped (decided 2026-12-23).** EH marks them `isBalanceUntracked`. With no balance to mirror or check, ADR-0021 would hold every request forever. The setup check refuses them, so their leave is Unmapped leave and is keyed by hand. The test business has two (Compassionate Leave and Paid Community Service Leave), so expect clients to have some.
- **The mapping also holds each side's name, and the setup check compares it with the live one (decided 2026-12-24).** A different name is refused, because it's the only sign that a real ID was copied from the wrong row. Names never choose or suggest a pair, and the Worker uses only the IDs. The cost: renaming a mapped type in either system blocks the next deploy until the file is updated. The running Worker isn't affected.
- **A system the setup check can't read in full is a refusal, never a pass (decided 2026-12-24).**
