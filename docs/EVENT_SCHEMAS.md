# WorkloadGovernor event schema compatibility

This page maps the on-chain event producer to its decoder and consumers. The
Rust tuple emitted by the contract is the source of truth for topics and data;
the JSON returned by an API is a decoded representation, not the contract ABI.

## Producer, decoder, and consumers

| Stage | Source | Responsibility |
|---|---|---|
| Contract producer | [`src/events.rs`](../src/events.rs) | Publishes Soroban topics and data for contract state changes. `topics[0]` is the `WG` namespace, `topics[1]` is the event symbol, and `topics[2]` is the primary actor address. Tuple field order in this file is ABI. |
| Contract entry points | [`src/lib.rs`](../src/lib.rs) | Calls the event helpers after successful state changes. A rejected operation must not emit its success event. |
| Decoder and validation | [`src/eventIndexer.ts`](../src/eventIndexer.ts), [`src/contractEventSchema.ts`](../src/contractEventSchema.ts) | Reads RPC event records, decodes the topic/data tuple, validates recognized event shapes, and turns them into normalized records. |
| Persistence and replay | [`src/db.ts`](../src/db.ts), [`src/eventIndexer.ts`](../src/eventIndexer.ts) | Stores normalized events. The deduplication identity is the ledger, transaction hash, and event index, so replaying historical ledgers does not create duplicate records. |
| REST and live consumers | [`src/routes/events.ts`](../src/routes/events.ts), [`src/services/event-bus.ts`](../src/services/event-bus.ts), `frontend/src/hooks/useLiveUpdates.tsx` | Exposes indexed records through the events API and publishes live updates to connected clients. |
| Fixtures and schema artifacts | [`docs/schemas/contract-events.json`](schemas/contract-events.json), `tests/unit/contract-event-validation.test.ts`, `src/test.rs` | Record the external shape and guard the decoder against ABI drift. Keep fixtures aligned with the Rust producer. |

The generated API representation may use different field names from the
contract tuple. Do not infer the XDR tuple from a REST response. Update the
producer, decoder, schema artifact, fixtures, and consumer mapping together
when changing an event.

## Current normalized event fields

The indexer currently consumes the application and assignment lifecycle events
and maps the recognized data into these stable database fields:

| Event symbol | Contract data tuple | Normalized fields used by the indexer |
|---|---|---|
| `applied` | `(org_id, issue_id)`; actor topic is the contributor | `event_type`, `contributor`, `org_id`, `issue_id` |
| `withdrew` | `(org_id, issue_id)`; actor topic is the contributor | `event_type`, `contributor`, `org_id`, `issue_id` |
| `assigned` | `(maintainer, org_id, issue_id)`; actor topic is the contributor | `event_type`, `contributor`, `org_id`, `issue_id` |
| `completed` | `(maintainer, org_id, issue_id)`; actor topic is the contributor | `event_type`, `contributor`, `org_id`, `issue_id` |
| `revoked` | `(maintainer, org_id, issue_id)`; actor topic is the contributor | `event_type`, `contributor`, `org_id`, `issue_id` |

The contract also emits administrative and configuration events. Before
adding one to the indexer, confirm that its fields are needed by a current
consumer and define an explicit normalized mapping.

## Compatibility checklist

Before changing an event:

1. Find the `env.events().publish(...)` call and every caller in `src/lib.rs`.
2. Record the namespace, event symbol, actor topic, data tuple order, and XDR
   types. Do not silently reorder or reuse a symbol with a different shape.
3. Update the decoder and schema validator to accept the intended shape. If
   historical records use an earlier shape, keep a version-aware decoding path
   instead of interpreting old data as the new tuple.
4. Update `docs/schemas/contract-events.json` and fixtures for both the new
   event and representative historical records. Include a rejected-operation
   fixture that proves no success event is emitted.
5. Review indexer persistence, deduplication, REST serialization, live event
   consumers, and any backfill/replay path. A replay must preserve the original
   `(ledger, transaction hash, event index)` identity.

### Additive change example

Suppose an `applied` event needs a client-visible source label. Do not insert a
field between `org_id` and `issue_id`, because positional tuple decoders would
then read the issue ID as a string. Preserve the existing tuple for historical
events and add a versioned event symbol, for example `applied_v2`, with an
explicit tuple `(org_id, issue_id, source)`. The decoder should map both
symbols to the same normalized `applied` record, using `null` or a documented
default for `source` on historical events. Add fixtures for both tuple shapes,
then confirm that replaying the old fixture retains its original IDs and does
not create a duplicate normalized row.

The checked-in `docs/schemas/contract-events.json` is an external schema
artifact and currently describes a legacy two-topic layout. It is not aligned
with the current three-topic producer in `src/events.rs`; treat the Rust source
as authoritative until the JSON Schema is updated. Clients should not use the
stale event names or tuple layouts in that artifact.

## Governance event ABI fixture

The active contract uses the shared three-topic layout
`(Symbol("WG"), Symbol(event_name), primary_address)`. The following payload
order is part of the contract event ABI; proposal IDs must be used to correlate
proposals that request the same cap:

| Event name | Primary address topic | Data fields, in order |
| --- | --- | --- |
| `ms_set` | Admin | `threshold: u32`, `signer_count: u32` |
| `cap_prop` | Proposer | `proposal_id: u32`, `new_global_cap: u32` |
| `cap_vote` | Voter | `proposal_id: u32`, `approve: bool` |
| `cap_exec` | Executor | `proposal_id: u32`, `new_global_cap: u32` |

A successful `set_admin_threshold` emits one `ms_set` event with the configured
threshold and number of signers. A rejected update emits no `ms_set` policy
event. A rejected cap execution emits no `cap_exec` event. The Rust regression
fixtures in [`src/test.rs`](../src/test.rs) assert these topic and data positions
against events produced by the contract.
