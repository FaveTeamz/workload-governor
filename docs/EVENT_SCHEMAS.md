# WorkloadGovernor Event Schemas

## Event Types

### 1. Apply Event
```json
{
  "action": "apply",
  "contributor": "G...",
  "org_id": "org-123",
  "issue_id": 456
}{
  "action": "withdraw",
  "contributor": "G...",
  "org_id": "org-123",
  "issue_id": 456
}{
  "action": "assign",
  "contributor": "G...",
  "maintainer": "G...",
  "org_id": "org-123",
  "issue_id": 456
}{
  "action": "complete",
  "contributor": "G...",
  "maintainer": "G...",
  "org_id": "org-123",
  "issue_id": 456
}
{
  "action": "revoke",
  "contributor": "G...",
  "maintainer": "G...",
  "org_id": "org-123",
  "issue_id": 456
}
{
  "action": "register_maintainer",
  "maintainer": "G...",
  "org_id": "org-123"
}
cargo test -- --nocapture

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
