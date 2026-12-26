# Indexer event validation and quarantine

Before inserting into `contract_events`, the indexer validates the exact XDR
types and tuple lengths emitted by `src/events.rs`. The runtime schema is in
`src/contractEventSchema.ts`; update it alongside contract event ABI changes.
Validation accepts SDK v12 `ScVal` objects, raw RPC base64, and legacy `{ xdr }`
wrappers. SDK `ledgerClosedAt` and legacy `createdAt` timestamps are supported.

Every event must have three topics: `(Symbol("WG"), Symbol(event_name), Address)`.
Data must be an XDR vector with exactly the following fields:

| Event | Data tuple |
| --- | --- |
| `applied`, `withdrew` | `(org_id: Symbol, issue_id: u32)` |
| `assigned`, `completed`, `revoked` | `(maintainer: Address, org_id: Symbol, issue_id: u32)` |
| `maint_reg`, `maint_dreg` | `(admin: Address, org_id: Symbol)` |
| `init` | `(admin: Address, ledger_seq: u32)` |
| `mig_done` | `(entries_migrated: u32,)` |
| `ms_set` | `(threshold: u32, signer_count: u32)` |
| `cap_prop`, `cap_exec` | `(proposal_id: u32, new_global_cap: u32)` |
| `cap_vote` | `(proposal_id: u32, approve: bool)` |
| `adm_act` | `(nonce: u32,)` |

The indexer projects `applied`, `withdrew`, `assigned`, `completed`, `revoked`,
and `maint_reg` into `contract_events`. Other valid ABI events are skipped.
Unknown event names, invalid topics or data, and invalid database record
metadata are quarantined with their serialized RPC payload and validation reason.
Quarantined events do not produce live notifications.

Apply migration `4_indexer_quarantine.js` before deploying to an existing database.
It creates `indexer_quarantine` and widens `contract_events.issue_id` to `BIGINT`
to support the full on-chain `u32` range. Rolling back the migration requires all
stored issue IDs to fit PostgreSQL `INTEGER`. The database bootstrap also creates
the quarantine table for new installations.

Inspect rejected events with:

```sql
SELECT contract_id, event_id, reason, raw_event, created_at
FROM indexer_quarantine
ORDER BY created_at DESC
LIMIT 100;
```

The `(contract_id, event_id)` unique constraint prevents duplicate quarantine rows
on replay. Events with a missing ID retain a nullable `event_id` so their malformed
metadata cannot prevent inspection. A failed quarantine write propagates to the
polling retry loop, keeping the batch cursor unchanged. After a successful
quarantine write, indexing continues with the next event in the batch.

## Reconcile a quarantined ledger range

Use a bounded ledger interval and a fictional Horizon event ID such as
`900000-2`. The event ID is a source identifier; it is not an instruction to
edit the quarantine row. First capture the range and inspect the rejected
payloads without changing data:

```sql
-- Record the total indexed rows and event identities for the interval.
SELECT ledger_seq, tx_hash, event_index, event_type, org_id, issue_id
FROM contract_events
WHERE ledger_seq BETWEEN 900000 AND 900010
ORDER BY ledger_seq, tx_hash, event_index;

-- Inspect the rejected source event and its validation reason.
SELECT contract_id, event_id, reason, raw_event, created_at
FROM indexer_quarantine
WHERE contract_id = '<contract-id>'
  AND event_id = '900000-2';

-- Check whether the source identity is already indexed under a normalized key.
SELECT ledger_seq, tx_hash, event_index, event_type, org_id, issue_id
FROM contract_events
WHERE ledger_seq = 900000
  AND (tx_hash = '900000-2' OR tx_hash = '<transaction-hash>');
```

For an interval with two expected relevant events, record both source IDs and
confirm the quarantine query returns exactly the rejected ID while the indexed
query shows the other event. Event-free ledgers contribute zero expected event
rows; they are not evidence of missing data by themselves. Compare identities
and event types, not only row totals, because a duplicate can preserve a total
while hiding a missing event.

After identifying the cause, use the supported indexer recovery procedure for
the deployment (restore the cursor or replay the affected range through the
normal ingestion path) only after the schema/decoder issue is corrected. The
unique `(ledger_seq, tx_hash, event_index)` key makes an indexed replay
idempotent. This repository does not provide an operator endpoint that retries
a single quarantine row, so do not delete or rewrite quarantine rows manually
or treat the historical backfill CLI as a quarantine-reprocessing command.

Repeat the same read-only range and identity queries after recovery. The
expected result is that the corrected event appears once in `contract_events`,
no duplicate identity exists, and the quarantine row remains as an audit record
of the original rejection. If the event still fails validation, counts differ
from the source range, or the deployment has no documented cursor recovery
procedure, stop and escalate to the indexer maintainer with the contract ID,
ledger interval, event IDs, reason text, and query results. Do not infer
successful reconciliation from a cleared alert alone.
