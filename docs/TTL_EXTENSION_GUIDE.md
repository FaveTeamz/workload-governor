# Application TTL Configuration and Extension

Workload Governor stores pending application markers and each contributor’s global pending count in Soroban temporary storage. The entries expire by ledger sequence, not by a wall-clock timestamp. The contract’s default threshold and extension target are both 17,280 ledgers (about 24 hours at roughly five seconds per ledger); the admin can change them with `set_application_ttl_config`.

## Threshold and target

The contract calls Soroban `temporary().extend_ttl(key, threshold, extend_to)`. Soroban compares the entry’s **remaining TTL in ledgers** with `threshold`. Only when the remaining TTL is strictly below the threshold does it reset the remaining TTL to `extend_to`. At or above the threshold it is a no-op. The target is a duration from the current ledger, not an absolute expiry ledger or Unix timestamp.

For a configured threshold of 100 ledgers and target of 500 ledgers:

| Remaining TTL when the call runs | Result for an existing entry |
|---:|---|
| 99 ledgers (below threshold) | Reset remaining TTL to 500 ledgers from the current ledger. |
| 100 ledgers (at threshold) | No change; the threshold comparison is strict. |
| 101 ledgers (above threshold) | No change. |

The contract defaults to threshold = target = 17,280. In that configuration, a successful extension near expiry restores the entry to 17,280 remaining ledgers. Configure target greater than threshold when clients should extend entries to a longer window than the point at which extension becomes eligible.

## Valid configuration

`set_application_ttl_config(threshold_ledgers, extend_to_ledgers)` is admin-authorized. Both values must be at least 1, the threshold must be no greater than the target, and the target must not exceed the Soroban temporary-storage platform maximum of 535,000 ledgers. Invalid pairs return `InvalidApplicationTtl` (code 22).

Examples:

- `100, 500`: valid; entries with fewer than 100 ledgers remaining extend to 500.
- `500, 500`: valid; entries below 500 extend back to 500.
- `0, 500`: invalid because the threshold must be nonzero.
- `500, 100`: invalid because target is below threshold.
- `100, 535001`: invalid because target exceeds the platform cap.

## Who can request an extension

`extend_application_ttl(contributor, org_id, issue_id)` is permissionless: any client may submit it, but the referenced pending application must still exist. It validates the IDs and returns `ApplicationNotFound` if that entry has already expired, been withdrawn, or been consumed by an assignment. The application entry is extended using the configured threshold and target. If the contributor’s global count entry is present, that entry is extended too; if it is absent, the contract skips it. A call does not recreate an expired application or count.

## Client guidance

Treat ledger counts as ledger counts. A UI may estimate time from recent ledger close times, but it should label the value as an estimate and should not calculate expiry from a submitted-at timestamp. After a successful transaction, refresh the contract state. If the application is no longer present, explain that it must be submitted again rather than offering a TTL extension.

Source: [`src/storage.rs`](../src/storage.rs) (`APP_TTL_*` constants and storage extension helpers) and [`src/lib.rs`](../src/lib.rs) (`set_application_ttl_config` and `extend_application_ttl`).
