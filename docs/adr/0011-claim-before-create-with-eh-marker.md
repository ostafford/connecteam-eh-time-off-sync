# Exactly-once EH leave records: a Claim before create, and an EH marker in notes

EH Payroll's create-leave body has no `externalId` or other caller-supplied key, only a free-text `notes` field (AU OpenAPI spec, https://api.keypay.com.au/swagger-au.json). So the sync guarantees one EH leave record per Leave request itself:

1. Before calling EH, it writes a Claim keyed uniquely by the Connecteam request ID and the Round. The webhook nudge and the Reconciliation poll race for it, and only one wins.
2. The create puts the EH marker `CT:<request ID>#<Round>` in `notes`.
3. The returned EH leave ID is stored against the Claim.

The Round starts at 1 and goes up by one each time the sync creates a replacement EH leave record for the same request: after an edit, or after a re-approval of leave it had declined (ADR-0009). Decided 2026-12-22, after demo test C4 showed a declined request can be re-approved with the same ID. A Claim keyed by request ID alone would treat the re-approval as already sent, so EH would never get the leave.

A Claim with no EH ID (a timeout or crash mid-create) is never re-created blindly. The sync lists that employee's EH leave requests and searches for that Round's marker. If it finds the record, it adopts it. If not, it alerts an admin. Each employee's work runs one at a time.

Rejected: a unique key plus automatic retry, which pays leave twice when a create succeeds but its response is lost. This is the playbook rule: never auto-retry a non-idempotent write.

## Consequences

- The queue or worker that creates EH leave records uses `max_retries: 0` for the create step. A failure goes to a human, not to a retry. ADR-0027 says what each outcome does to the Claim.
- An admin can edit `notes` in EH, so the marker can disappear. The Claim is the main record, and a missing marker only weakens the recovery search.
- **The marker is also looked for before a first create (added 2026-12-26, #9).** If a record has it and there's no Claim, the request is held (ADR-0028).
- `notes` survives a create and comes back unchanged from `GET .../employee/{employeeId}/leaverequest` (tested 2026-12-22, demo tests E1 and E3, with markers of the form `CT:<id>`; the `#<Round>` suffix is plain text in the same field).
- Rejected for re-approval: reusing the declined record's Claim, and keying by request ID plus a hash of the details (an edit back to the original details would collide).
