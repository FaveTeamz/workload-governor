# API Reference

WorkloadGovernor exposes two interfaces:

1. **Soroban contract functions** — called directly on-chain via the Stellar CLI or an SDK.
2. **REST API** — a backend service that builds and simulates Soroban transactions, and exposes read queries over HTTP.

> **OpenAPI / Swagger UI:** When the service is running, interactive REST docs are available at `/docs`.

---

## Contract ID placeholder

All CLI examples below use `<CONTRACT_ID>` as a placeholder for the deployed contract address (e.g. `CCHKV2NFHBZE3WX5DMPCDJXE6YSWCUHLHAVD3BPQ`). Replace it with your actual contract ID for testnet or mainnet.

---

## Authentication — Contract Functions

| Function type | Auth requirement |
|---|---|
| Admin (`initialize`, `register_maintainer`, `upgrade`) | Transaction must be signed by the stored admin address |
| Contributor (`apply_for_issue`, `withdraw_application`) | Transaction must be signed by the `contributor` argument address |
| Maintainer (`assign_issue`, `complete_assignment`, `revoke_assignment`) | Transaction must be signed by a registered maintainer for the target `org_id` |
| Read-only (all `get_*`, `has_*`, `is_*`) | No authentication required |
| TTL management (`extend_application_ttl`) | No authentication required |

---

## Contract Functions

### `initialize`

**Type:** State-changing · Admin-only (first call is open, but enforces admin auth)

**Description**

One-time contract setup. Stores the admin address in persistent storage and emits an `initialized` event. Must be called before any other state-changing function. Calling a second time raises `AlreadyInitialized`.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `admin` | `Address` | The address that will hold admin privileges for the lifetime of this contract. Must sign the transaction. |

**Return value**

`()` — no return value on success.

**Errors**

| Code | Variant | Condition |
|---|---|---|
| 1 | [`AlreadyInitialized`](error-reference.md#error-1--alreadyinitialized) | `initialize` has already been called on this contract |

**Stellar CLI example**

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  --source admin-account \
  -- initialize \
  --admin GDXYZ4RSAQE6SLNHXPK4KFHDPKQJKZWQIAMHUVBDKN7MNP3U2XVTEST
```

---

### `register_maintainer`

**Type:** State-changing · Admin-only

**Description**

Authorises a maintainer address to manage issues within a specific organisation. The operation is idempotent — calling it twice for the same `(maintainer, org_id)` pair is safe. Registration is per-pair: a maintainer registered for `rust_foundation` cannot act on `stellar_core` issues without a separate call.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `admin` | `Address` | The stored admin address. Must sign the transaction. |
| `maintainer` | `Address` | The address to grant maintainer rights to. |
| `org_id` | `Symbol` | Organisation identifier to authorise the maintainer for (case-sensitive, max 32 chars). |

**Return value**

`()` — no return value on success.

**Errors**

| Code | Variant | Condition |
|---|---|---|
| 2 | [`NotInitialized`](error-reference.md#error-2--notinitialized) | Contract has not been initialised |
| 3 | [`UnauthorizedAdmin`](error-reference.md#error-3--unauthorizedadmin) | Transaction not signed by the stored admin address |

**Stellar CLI example**

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  --source admin-account \
  -- register_maintainer \
  --admin GDXYZ4RSAQE6SLNHXPK4KFHDPKQJKZWQIAMHUVBDKN7MNP3U2XVTEST \
  --maintainer GMAIN7BFZLPQKRSUVWXY2ACDEJHK3MNO4PQRS5TUVWXYZ6ABCDTEST \
  --org_id rust_foundation
```

---

### `upgrade`

**Type:** State-changing · Admin-only

**Description**

Replaces the contract WASM in-place with a new version identified by its hash. The contract address does not change. The new WASM must already be uploaded to the network (`stellar contract upload`) before calling this function.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `new_wasm_hash` | `BytesN<32>` | 32-byte hash of the replacement WASM, as returned by `stellar contract upload`. |

**Return value**

`()` — no return value on success. After the transaction lands, the contract immediately executes the new WASM.

**Errors**

| Code | Variant | Condition |
|---|---|---|
| 2 | [`NotInitialized`](error-reference.md#error-2--notinitialized) | Contract has not been initialised |
| 3 | [`UnauthorizedAdmin`](error-reference.md#error-3--unauthorizedadmin) | Transaction not signed by the stored admin address |

**Stellar CLI example**

```bash
# Step 1: upload the new WASM and capture the hash
NEW_HASH=$(stellar contract upload \
  --wasm target/wasm32v1-none/release/workload_governor.wasm \
  --network testnet \
  --source admin-account)

# Step 2: invoke upgrade with the hash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  --source admin-account \
  -- upgrade \
  --new_wasm_hash "$NEW_HASH"
```

---

### `apply_for_issue`

**Type:** State-changing · Contributor

**Description**

Submits a pending application for a contributor to work on a specific issue. Creates two temporary-storage entries (global app counter and per-issue sentinel), both with the Wave TTL. The global cap of 15 pending applications is enforced atomically.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `contributor` | `Address` | Address submitting the application. Must sign the transaction. |
| `org_id` | `Symbol` | Organisation the issue belongs to (case-sensitive, max 32 chars). |
| `issue_id` | `u32` | Numeric issue identifier. Must be greater than 0. |

**Return value**

`()` — no return value on success.

**Errors**

| Code | Variant | Condition |
|---|---|---|
| 2 | [`NotInitialized`](error-reference.md#error-2--notinitialized) | Contract has not been initialised |
| 5 | [`UnauthorizedContributor`](error-reference.md#error-5--unauthorizedcontributor) | Transaction not signed by the `contributor` address |
| 6 | [`GlobalApplicationLimitReached`](error-reference.md#error-6--globalapplicationlimitreached) | Contributor already has 15 pending applications |
| 8 | [`DuplicateApplication`](error-reference.md#error-8--duplicateapplication) | Application for this triple already exists |

**Stellar CLI example**

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  --source alice-account \
  -- apply_for_issue \
  --contributor GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST \
  --org_id rust_foundation \
  --issue_id 1024
```

---

### `withdraw_application`

**Type:** State-changing · Contributor

**Description**

Cancels a contributor's pending application for a specific issue. Removes the application sentinel from temporary storage and decrements the global application counter. If the counter reaches zero the counter entry is also removed to free storage.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `contributor` | `Address` | Address whose application is being withdrawn. Must sign the transaction. |
| `org_id` | `Symbol` | Organisation the issue belongs to. |
| `issue_id` | `u32` | Numeric issue identifier. |

**Return value**

`()` — no return value on success.

**Errors**

| Code | Variant | Condition |
|---|---|---|
| 2 | [`NotInitialized`](error-reference.md#error-2--notinitialized) | Contract has not been initialised |
| 5 | [`UnauthorizedContributor`](error-reference.md#error-5--unauthorizedcontributor) | Transaction not signed by the `contributor` address |
| 9 | [`ApplicationNotFound`](error-reference.md#error-9--applicationnotfound) | No pending application exists for the triple |

**Stellar CLI example**

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  --source alice-account \
  -- withdraw_application \
  --contributor GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST \
  --org_id rust_foundation \
  --issue_id 1024
```

---

### `assign_issue`

**Type:** State-changing · Maintainer

**Description**

Converts a pending application into an active assignment. Atomically:
1. Removes the application entry and decrements the global app counter.
2. Increments the contributor's org-level assignment counter.
3. Creates the persistent assignment sentinel.

The contributor must have a pending application for the issue before this function can be called.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `maintainer` | `Address` | Registered maintainer address. Must sign the transaction. |
| `contributor` | `Address` | Contributor being assigned. Must have a pending application. |
| `org_id` | `Symbol` | Organisation the issue belongs to. The maintainer must be registered for this org. |
| `issue_id` | `u32` | Numeric issue identifier. |

**Return value**

`()` — no return value on success.

**Errors**

| Code | Variant | Condition |
|---|---|---|
| 2 | [`NotInitialized`](error-reference.md#error-2--notinitialized) | Contract has not been initialised |
| 4 | [`UnauthorizedMaintainer`](error-reference.md#error-4--unauthorizedmaintainer) | Caller is not registered as maintainer for `org_id` |
| 9 | [`ApplicationNotFound`](error-reference.md#error-9--applicationnotfound) | Contributor has no pending application for this issue |
| 7 | [`OrgAssignmentLimitReached`](error-reference.md#error-7--orgassignmentlimitreached) | Contributor already has 4 active assignments in `org_id` |
| 11 | [`AlreadyAssigned`](error-reference.md#error-11--alreadyassigned) | An active assignment already exists for this triple |

**Stellar CLI example**

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  --source maintainer-account \
  -- assign_issue \
  --maintainer GMAIN7BFZLPQKRSUVWXY2ACDEJHK3MNO4PQRS5TUVWXYZ6ABCDTEST \
  --contributor GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST \
  --org_id rust_foundation \
  --issue_id 1024
```

---

### `complete_assignment`

**Type:** State-changing · Maintainer

**Description**

Marks an active assignment as completed and frees the assignment slot. Removes the assignment sentinel from persistent storage and decrements the contributor's org-level assignment counter. If the counter reaches zero the counter entry is also removed.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `maintainer` | `Address` | Registered maintainer address. Must sign the transaction. |
| `contributor` | `Address` | Contributor whose assignment is being completed. |
| `org_id` | `Symbol` | Organisation the issue belongs to. The maintainer must be registered for this org. |
| `issue_id` | `u32` | Numeric issue identifier. |

**Return value**

`()` — no return value on success.

**Errors**

| Code | Variant | Condition |
|---|---|---|
| 2 | [`NotInitialized`](error-reference.md#error-2--notinitialized) | Contract has not been initialised |
| 4 | [`UnauthorizedMaintainer`](error-reference.md#error-4--unauthorizedmaintainer) | Caller is not registered as maintainer for `org_id` |
| 10 | [`AssignmentNotFound`](error-reference.md#error-10--assignmentnotfound) | No active assignment exists for the triple |

**Stellar CLI example**

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  --source maintainer-account \
  -- complete_assignment \
  --maintainer GMAIN7BFZLPQKRSUVWXY2ACDEJHK3MNO4PQRS5TUVWXYZ6ABCDTEST \
  --contributor GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST \
  --org_id rust_foundation \
  --issue_id 1024
```

---

### `revoke_assignment`

**Type:** State-changing · Maintainer

**Description**

Cancels an active assignment and frees the assignment slot. Semantically identical to `complete_assignment` except the emitted event is `assignment_revoked` rather than `assignment_completed`. Use this when a contributor's work is being cancelled rather than accepted.

Also raises `CounterInconsistency` (code 13) if the assignment entry exists but the org counter is 0, which indicates storage corruption from a prior migration.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `maintainer` | `Address` | Registered maintainer address. Must sign the transaction. |
| `contributor` | `Address` | Contributor whose assignment is being revoked. |
| `org_id` | `Symbol` | Organisation the issue belongs to. The maintainer must be registered for this org. |
| `issue_id` | `u32` | Numeric issue identifier. |

**Return value**

`()` — no return value on success.

**Errors**

| Code | Variant | Condition |
|---|---|---|
| 2 | [`NotInitialized`](error-reference.md#error-2--notinitialized) | Contract has not been initialised |
| 4 | [`UnauthorizedMaintainer`](error-reference.md#error-4--unauthorizedmaintainer) | Caller is not registered as maintainer for `org_id` |
| 10 | [`AssignmentNotFound`](error-reference.md#error-10--assignmentnotfound) | No active assignment exists for the triple |
| 13 | [`CounterInconsistency`](error-reference.md#error-13--counterinconsistency) | Assignment entry present but org counter is 0 — storage corruption |

**Stellar CLI example**

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  --source maintainer-account \
  -- revoke_assignment \
  --maintainer GMAIN7BFZLPQKRSUVWXY2ACDEJHK3MNO4PQRS5TUVWXYZ6ABCDTEST \
  --contributor GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST \
  --org_id rust_foundation \
  --issue_id 1024
```

---

### `extend_application_ttl`

**Type:** State-changing (TTL only) · No authentication required

**Description**

Resets the TTL of a contributor's pending application entries to the full Wave duration. Anyone can call this — no authentication required. Useful for preventing an application from expiring before a maintainer can act on it. Extends both the per-issue application sentinel and the global application counter (the counter extension is skipped silently if the counter key is absent).

**Parameters**

| Name | Type | Description |
|---|---|---|
| `contributor` | `Address` | Owner of the application whose TTL is being extended. |
| `org_id` | `Symbol` | Organisation the issue belongs to. |
| `issue_id` | `u32` | Numeric issue identifier. |

**Return value**

`()` — no return value on success.

**Errors**

| Code | Variant | Condition |
|---|---|---|
| 9 | [`ApplicationNotFound`](error-reference.md#error-9--applicationnotfound) | No pending application exists for the triple; nothing to extend |

**Stellar CLI example**

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  --source any-account \
  -- extend_application_ttl \
  --contributor GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST \
  --org_id rust_foundation \
  --issue_id 1024
```

---

### `get_global_application_count`

**Type:** Read-only · No authentication required

**Description**

Returns the contributor's current global pending-application count. Returns `0` if the contributor has never applied or if all entries have expired.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `contributor` | `Address` | Address to query. |

**Return value**

`u32` in the range `[0, 15]`. A value of `15` means the contributor has reached the global cap.

**Errors**

None — this function never panics.

**Stellar CLI example**

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  -- get_global_application_count \
  --contributor GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST
```

---

### `get_org_assignment_count`

**Type:** Read-only · No authentication required

**Description**

Returns the contributor's active assignment count for the given organisation. Returns `0` if the contributor has no active assignments in `org_id`.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `contributor` | `Address` | Address to query. |
| `org_id` | `Symbol` | Organisation to query within. |

**Return value**

`u32` in the range `[0, 4]`. A value of `4` means the contributor has reached the per-org cap.

**Errors**

None — this function never panics.

**Stellar CLI example**

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  -- get_org_assignment_count \
  --contributor GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST \
  --org_id rust_foundation
```

---

### `has_applied`

**Type:** Read-only · No authentication required

**Description**

Returns `true` if the contributor has a pending application for the given issue. Returns `false` if the application is absent or has expired.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `contributor` | `Address` | Address to query. |
| `org_id` | `Symbol` | Organisation the issue belongs to. |
| `issue_id` | `u32` | Numeric issue identifier. |

**Return value**

`bool` — `true` if a pending application exists, `false` otherwise.

**Errors**

None — this function never panics.

**Stellar CLI example**

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  -- has_applied \
  --contributor GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST \
  --org_id rust_foundation \
  --issue_id 1024
```

---

### `is_assigned`

**Type:** Read-only · No authentication required

**Description**

Returns `true` if the contributor is actively assigned to the given issue. Assignments are stored in persistent storage and do not expire, so `false` definitively means no active assignment exists.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `contributor` | `Address` | Address to query. |
| `org_id` | `Symbol` | Organisation the issue belongs to. |
| `issue_id` | `u32` | Numeric issue identifier. |

**Return value**

`bool` — `true` if an active assignment exists, `false` otherwise.

**Errors**

None — this function never panics.

**Stellar CLI example**

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  -- is_assigned \
  --contributor GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST \
  --org_id rust_foundation \
  --issue_id 1024
```

---

## REST API

The WorkloadGovernor backend exposes a REST API for querying issues, contributor state, and building Soroban transactions. The API is mounted at the root of the deployed service.

### Mounted route prefixes and complete paths

`src/app.ts` mounts routers at these prefixes. Router-local paths are appended
to the mount prefix; the table shows the complete path clients call. OpenAPI
coverage is incomplete in the current `openapi.yaml`, so the final column
identifies route/documentation drift rather than implying an absent operation
is part of the specification.

| Router mount | Complete path examples | Authentication | OpenAPI status |
|---|---|---|---|
| `/health` | `GET /health` | Anonymous | [`getHealth`](../openapi.yaml#L16) documents `/health`. |
| `/api/issues` | `GET /api/issues`, `GET /api/issues/:org_id/:issue_id` | Anonymous requests use IP rate limits; optional `Authorization: Bearer <API_KEY>` selects a key tier. | [`listIssues`](../openapi.yaml#L36) covers `/api/issues`; issue detail is not represented. |
| `/api/contributors` | `GET /api/contributors/:address/activity`, `GET /api/contributors/:address/summary`, `GET /api/contributors/contributors/:address/stats` | Anonymous or optional bearer API key, subject to route-level rules. | [`listContributors`](../openapi.yaml#L66) covers the base route. Several subpaths are not represented. |
| `/api/v1/contributors` | Same contributor router under `/api/v1/contributors/...` | Same as `/api/contributors`. | Versioned alias is not separately represented in the current schema. The router also retains doubled `contributors/contributors/...` paths for a few handlers. |
| `/api/admin` | `POST /api/admin/maintainers`, `POST /api/admin/caps`, `GET /api/admin/consistency`, `POST /api/admin/consistency/remediate` | These handlers use `signatureAuthMiddleware`; this is not the dead-letter `ADMIN_TOKEN` check. | [`registerMaintainer`](../openapi.yaml#L84) and consistency paths (around [line 631](../openapi.yaml#L631)) are represented; caps is absent. |
| `/api/api-keys` | `POST /api/api-keys`, `POST /api/api-keys/:id/rotate`, `DELETE /api/api-keys/:id` | Admin token check plus the global API-key middleware; see [API key rotation](api-key-guide.md#rotating-a-key-for-a-running-integration). | Key-management operations are not fully represented. |
| `/api/transactions` | `POST /api/transactions/apply`, `POST /api/transactions/withdraw`, `POST /api/transactions/assign`, `POST /api/transactions/complete`, `POST /api/transactions/revoke`, `POST /api/transactions/submit` | Anonymous or optional bearer API key, plus wallet signature verification on transaction submission. | [`apply`](../openapi.yaml#L136), [`withdraw`](../openapi.yaml#L156), [`assign`](../openapi.yaml#L176), [`complete`](../openapi.yaml#L196), and [`revoke`](../openapi.yaml#L216) are represented; `submit` is absent. |
| `/api/events` | `GET /api/events`, `GET /api/events/stream` | Anonymous or optional bearer API key. | [`GET /api/events`](../openapi.yaml#L236) is documented; the live stream route is absent. |
| `/api/verify-xdr` | `POST /api/verify-xdr` | Anonymous or optional bearer API key; request size and rate limits apply. | The source mounts this path, but OpenAPI documents only the `/verify-xdr` alias. |
| `/verify-xdr` | `POST /verify-xdr` | Same as `/api/verify-xdr`. | [`postVerifyXdr`](../openapi.yaml#L651) documents this alias. |
| `/api/v1/leaderboard` | `GET /api/v1/leaderboard` | Anonymous or optional bearer API key. | [`GET /api/v1/leaderboard`](../openapi.yaml#L301) is documented. |
| `/api/v1/audit` | `GET /api/v1/audit/logs` | Anonymous or optional bearer API key unless a route adds a stricter check. | [`GET /api/v1/audit/logs`](../openapi.yaml#L354) is documented. |
| `/api/admin/webhooks` | `GET /api/admin/webhooks/dlq`, `POST /api/admin/webhooks/dlq/:id/replay` | `Authorization: Bearer <ADMIN_TOKEN>`; this router is mounted before generic API-key middleware. | Not fully represented in the current schema. |
| `/webhooks` | `POST /webhooks/github`, `POST /webhooks/org`, `DELETE /webhooks/org/:id`, `GET /webhooks/org/:webhookId/deliveries` | GitHub delivery uses its signature; organization webhook-management routes apply their own authorization. | Compare the mounted webhook paths with `openapi.yaml`. |
| `/` | Organization routes such as `GET /orgs` and `/orgs/:orgId/applications` | Anonymous reads; protected mutations apply their route-specific admin check. | [`GET /orgs`](../openapi.yaml#L425) and [`GET /orgs/{orgId}/applications`](../openapi.yaml#L501) are documented. |

The `/api/v1/contributors` and `/verify-xdr` paths are aliases in the current
application. The source mounts `POST /api/verify-xdr` and `POST /verify-xdr`;
the route comment still says `/api/v1/verify-xdr`, while OpenAPI documents only
`/verify-xdr`. Update the schema, comment, or route only as a deliberate
compatibility change. The `Authorization` bearer
header is used for database API keys. A missing bearer key is allowed on
routes that do not add stricter authentication and receives the anonymous
rate limit; an invalid supplied bearer key returns `401`.

### Authentication

Most read endpoints permit anonymous access. The generic API-key middleware
accepts a database API key in the `Authorization: Bearer <API_KEY>` header for
tiered rate limits. Admin routes perform additional route-specific checks.
The dead-letter routes require `Authorization: Bearer <ADMIN_TOKEN>`.

For API-key creation, rotation, and revocation details, see the
[API key guide](api-key-guide.md).

---

### Health

#### `GET /health`

Returns service liveness status. No authentication required.

**Response `200`**
```json
{ "status": "ok" }
```

---

### Organizations

The endpoints in this and the following sections are defined in [`openapi.yaml`](../openapi.yaml) and are kept in sync with this document by `scripts/check-api-docs-sync.js` (see [Changing a REST endpoint](contributing.md#changing-a-rest-endpoint)). Unless noted otherwise they require a bearer token (`Authorization: Bearer <token>`), and error responses use the shared `Error` shape:

```json
{ "error": "not_found", "message": "Org not found", "code": "ORG_NOT_FOUND" }
```

#### `GET /orgs`

List all registered organizations.

**Auth:** Bearer token

**Response `200`**
```json
[
  {
    "org_id": "org_stellar_001",
    "contract_address": "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM",
    "created_at": "2026-06-01T10:00:00Z"
  }
]
```

**Errors:** `401`, `500`

---

#### `GET /orgs/{orgId}/cap`

Return the effective per-org assignment cap. Returns the override set via `PUT /orgs/{orgId}/cap` when one exists, otherwise the platform default of `4`.

**Auth:** Bearer token

**Response `200`**
```json
{ "org_id": "my_org", "cap": 4 }
```

**Errors:** `401`, `404`, `429`, `500`

---

#### `PUT /orgs/{orgId}/cap`

Override the org-level assignment cap. The change takes effect on the next `assign_issue` call for the org.

**Auth:** Valid maintainer signature in the `Authorization` header

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `maintainer_address` | string | Yes | Registered maintainer Stellar address |
| `new_cap` | integer | Yes | New cap, `1`–`20` inclusive |

**Response `200`** — the updated `{ "org_id", "cap" }` object.

**Errors:** `400` (cap out of range), `401`, `403` (caller is not a maintainer of the org), `404`, `429`, `500`

---

### Org Issues and Applications

#### `GET /orgs/{orgId}/issues`

List open issues for an org.

**Auth:** Bearer token

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `limit` | integer | `20` | Page size, `1`–`100` |
| `offset` | integer | `0` | Number of records to skip |

**Response `200`**
```json
[
  {
    "issue_id": "issue_42",
    "org_id": "org_stellar_001",
    "title": "Fix memory leak in sync service",
    "description": null,
    "status": "open",
    "reward_xlm": 50.0,
    "created_at": "2026-06-01T10:00:00Z"
  }
]
```

**Errors:** `401`, `404`, `500`

---

#### `POST /orgs/{orgId}/issues`

Bulk-register up to 100 issues for an org in a single atomic operation. If any registration fails, all are rolled back. The response is a report listing the successes and failures.

**Auth:** Bearer token

**Response `201`** — a `BulkRegistrationReport`.

**Errors:** `400` (invalid payload or more than 100 issues), `401`, `404`, `409` (issue already registered), `500`

---

#### `GET /orgs/{orgId}/applications`

List pending applications for an org, aggregated from on-chain state via Soroban RPC. Results are cached in Redis for 30 seconds; the `X-Cache` response header is `HIT` when served from cache and `MISS` otherwise.

**Auth:** Bearer token

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `page` | integer | `1` | 1-based page number |
| `limit` | integer | `20` | Results per page, max `50` |

**Response `200`**
```json
{
  "org_id": "stellar-oss",
  "total": 12,
  "page": 1,
  "limit": 20,
  "applications": [
    {
      "contributor": "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN",
      "issue_id": 42,
      "applied_at_ledger": 1234567
    }
  ]
}
```

**Errors:** `401`, `404`, `500`

---

#### `POST /orgs/{orgId}/issues/{issueId}/apply`

Apply for an open issue on behalf of a contributor.

**Auth:** Bearer token

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `contributor` | string | Yes | Stellar address of the contributor applying |

**Response `201`**
```json
{ "success": true, "tx_hash": "a1b2c3…", "message": "Application submitted" }
```

**Errors:** `400`, `401`, `404`, `409` (duplicate application or global cap reached), `500`

---

#### `DELETE /orgs/{orgId}/issues/{issueId}/apply`

Withdraw a contributor's pending application for an issue.

**Auth:** Bearer token

**Query parameters**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `contributor` | string | Yes | Contributor address withdrawing the application |

**Response `204`** — no body.

**Errors:** `400`, `401`, `404` (no pending application), `500`

---

#### `GET /orgs/{orgId}/assignments`

List active assignments for an org.

**Auth:** Bearer token

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `contributor` | string | — | Filter by contributor address |
| `limit` | integer | `20` | Page size, `1`–`100` |
| `offset` | integer | `0` | Number of records to skip |

**Response `200`**
```json
[
  {
    "assignment_id": "asg_17",
    "org_id": "org_stellar_001",
    "issue_id": "issue_42",
    "contributor": "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN",
    "assigned_at": "2026-06-11T09:00:00Z"
  }
]
```

**Errors:** `401`, `404`, `500`

---

#### `GET /orgs/{orgId}/events`

List indexed on-chain events for an org.

**Auth:** Bearer token

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `contributor` | string | — | Filter by contributor address |
| `event_type` | string | — | One of `applied`, `withdrawn`, `assigned`, `completed`, `revoked` |
| `limit` | integer | `20` | Page size, `1`–`100` |
| `offset` | integer | `0` | Number of records to skip |

**Response `200`**
```json
[
  {
    "event_id": "981",
    "org_id": "org_stellar_001",
    "event_type": "applied",
    "issue_id": "issue_42",
    "contributor": "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN",
    "tx_hash": "a1b2c3…",
    "occurred_at": "2026-06-10T08:30:00Z"
  }
]
```

**Errors:** `401`, `404`, `500`

---

#### `GET /api/events`

List contract events with pagination and filtering across all organizations.

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `org_id` | string | — | Filter by organization ID |
| `event_type` | string | — | Filter by event type (`applied`, `withdrawn`, `assigned`, `completed`, `revoked`) |
| `start_date` | string (ISO-8601) | — | Filter events after this timestamp |
| `end_date` | string (ISO-8601) | — | Filter events before this timestamp |
| `limit` | integer | `50` | Maximum number of events to return (`1`–`1000`) |
| `offset` | integer | `0` | Number of events to skip |

**Response `200`**
```json
{
  "events": [
    {
      "id": 1,
      "org_id": "stellar-community",
      "event_type": "applied",
      "issue_id": "1",
      "contributor": "GA5W63S2GBKDV2GX2C5JJWDYYUO2WKZDPO7BAHNREUINNOAJCSOAK5EM",
      "tx_hash": "c1f7a4...",
      "occurred_at": "2026-10-19T12:00:00Z",
      "created_at": "2026-10-19T12:00:01Z"
    }
  ],
  "pagination": {
    "total": 1,
    "limit": 50,
    "offset": 0,
    "has_more": false
  }
}
```

**Errors:** `500`

---

### Contributor Profiles

#### `GET /contributors/{address}/stats`

Return global counters for a contributor.

**Auth:** Bearer token

**Response `200`**
```json
{
  "address": "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN",
  "global_application_count": 3,
  "org_assignment_counts": { "org_stellar_001": 1 }
}
```

`global_application_count` is always in the range `0`–`15` (the global cap).

**Errors:** `401`, `404`, `500`

---

#### `GET /contributors/{address}/summary`

Return the full aggregated profile for a contributor: global application and assignment counts, a per-org breakdown, and the last 50 on-chain events (newest first). Returns `404` when the contributor has no recorded on-chain activity.

**Auth:** Bearer token

**Response `200`**
```json
{
  "address": "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN",
  "global_application_count": 3,
  "global_assignment_count": 1,
  "orgs": [
    { "org_id": "org_stellar_001", "applications": 2, "assignments": 1 }
  ],
  "recent_events": [
    {
      "id": 981,
      "event_type": "applied",
      "org_id": "org_stellar_001",
      "issue_id": 42,
      "tx_hash": "a1b2c3…",
      "ledger": 1234567,
      "timestamp": "2026-06-10T08:30:00Z"
    }
  ]
}
```

**Errors:** `400` (malformed address), `401`, `404`, `429`, `500`

---

### Audit

#### `GET /audit`

Return paginated assignment cancellation records (`revoked`, `expired`, `completed`) for monitoring and compliance. Admin callers may omit `org_id` to query across all organisations.

**Auth:** Bearer token

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `org_id` | string | — | Organisation filter; required for non-admin callers |
| `page` | integer | `1` | 1-based page number |
| `pageSize` | integer | `50` | Page size, `1`–`200` |

**Response `200`**
```json
{
  "data": [
    {
      "event_type": "revoked",
      "actor": "GMAIN7BFZLPQKRSUVWXY2ACDEJHK3MNO4PQRS5TUVWXYZ6ABCDTEST",
      "contributor": "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN",
      "org_id": "org_stellar_001",
      "issue_id": 42,
      "reason": "Inactive for 14 days",
      "timestamp": "2026-06-20T12:00:00Z",
      "tx_hash": "d4e5f6…"
    }
  ],
  "total": 1,
  "page": 1,
  "pageSize": 50,
  "totalPages": 1
}
```

**Errors:** `400`, `401`, `403` (non-admin caller omitted `org_id`), `429`, `500`

---

### Admin Consistency

#### `GET /admin/consistency`

Invoke the contract's `check_consistency` function and return every `(contributor, org_id)` pair whose stored org assignment counter disagrees with the live assignment sentinels. Used to detect storage corruption after migrations.

**Auth:** Admin bearer token

**Query parameters**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `pairs` | string | Yes | JSON-encoded array of `[address, org_id]` pairs, e.g. `[["GABC...","my_org"]]` |
| `issue_ids` | string | Yes | Comma-separated issue IDs to probe per pair, e.g. `1,2,3,42` |

**Response `200`**
```json
{
  "inconsistent_pairs": [
    { "contributor": "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN", "org_id": "my_org" }
  ],
  "checked_at": "2026-06-21T09:00:00Z"
}
```

An empty `inconsistent_pairs` array means all probed pairs are consistent.

**Errors:** `400`, `401`, `403`, `429`, `500`

---

#### `POST /admin/consistency/remediate`

Rebuild the org assignment counter for each supplied pair from live assignment sentinels. Accepts the output of `GET /admin/consistency`.

**Auth:** Admin bearer token

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `pairs` | array of `{ contributor, org_id }` | Yes | Pairs to remediate |
| `issue_ids` | array of integers | Yes | Issue IDs to probe when rebuilding counters |

**Response `200`**
```json
{
  "remediated": [
    { "contributor": "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN", "org_id": "my_org" }
  ],
  "failed": [],
  "summary": { "total": 1, "remediated_count": 1, "failed_count": 0 }
}
```

Each `failed` entry has the shape `{ "pair": { … }, "reason": "…" }`.

**Errors:** `400`, `401`, `403`, `429`, `500`

---

### XDR Verification

#### `POST /verify-xdr`

Validate a base64-encoded signed Stellar transaction envelope without submitting it. The endpoint checks that the XDR is well-formed, targets the configured contract ID, is within its `timeBounds`, and carries a signature from the contributor address in the first operation argument.

**Auth:** None

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `xdr` | string | Yes | Base64-encoded signed transaction envelope |

**Response `200` — valid**
```json
{
  "ok": true,
  "signerAddress": "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN",
  "contractId": "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM"
}
```

**Response `200` — invalid**
```json
{ "ok": false, "reason": "TRANSACTION_EXPIRED", "detail": "maxTime 1718000000 is in the past" }
```

`reason` is one of `MISSING_SIGNATURE`, `SIGNER_MISMATCH`, `TRANSACTION_EXPIRED`, `TRANSACTION_NOT_YET_VALID`, `WRONG_CONTRACT`, `MALFORMED_XDR`, `MISSING_CONTRIBUTOR_ARG`.

**Errors:** `400`, `429`, `500`

---

### Issues

#### `GET /api/issues`

List issues, optionally filtered by organisation or status.

**Auth:** None

**Query parameters**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `org_id` | string | No | Filter by organisation ID |
| `status` | string | No | Filter by issue status (`open`, `assigned`, `completed`) |

**Example request**
```
GET /api/issues?org_id=rust_foundation&status=open
```

**Response `200`**
```json
[
  {
    "id": 1024,
    "org_id": "rust_foundation",
    "title": "Fix async executor hang on drop",
    "status": "open",
    "created_at": "2026-06-01T10:00:00Z"
  }
]
```

---

### Contributors

#### `GET /api/contributors/:address/applications`

List all pending applications submitted by a contributor.

**Auth:** None

**Path parameters**

| Parameter | Type | Description |
|---|---|---|
| `address` | string | Stellar address of the contributor |

**Example request**
```
GET /api/contributors/GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST/applications
```

**Response `200`**
```json
[
  {
    "id": 7,
    "contributor": "GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST",
    "issue_id": 1024,
    "title": "Fix async executor hang on drop",
    "status": "open",
    "created_at": "2026-06-10T08:30:00Z"
  }
]
```

---

#### `GET /api/contributors/:address/assignments`

List all active assignments for a contributor.

**Auth:** None

**Response `200`**
```json
[
  {
    "id": 3,
    "contributor": "GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST",
    "issue_id": 1024,
    "title": "Fix async executor hang on drop",
    "status": "assigned",
    "created_at": "2026-06-11T09:00:00Z"
  }
]
```

---

### Admin

#### `POST /api/admin/maintainers`

Register a maintainer address for an organisation.

**Auth:** `x-admin-token` header required

**Request body**

```json
{
  "address": "GMAIN7BFZLPQKRSUVWXY2ACDEJHK3MNO4PQRS5TUVWXYZ6ABCDTEST",
  "org_id": "rust_foundation"
}
```

**Response `201`**
```json
{
  "address": "GMAIN7BFZLPQKRSUVWXY2ACDEJHK3MNO4PQRS5TUVWXYZ6ABCDTEST",
  "org_id": "rust_foundation"
}
```

**Response `401`** — bad or missing token
```json
{ "error": "unauthorized" }
```

---

### Transactions

Transaction endpoints build and simulate Soroban XDR. The client receives a serialised transaction and fee estimate; the client signs and submits it to the Stellar network directly.

All transaction endpoints:
- **Method:** `POST`
- **Auth:** None (signing happens client-side)
- **Content-Type:** `application/json`

**Common success response `200`**
```json
{
  "xdr": "<base64-encoded transaction XDR>",
  "fee": 100,
  "minResourceFee": 50
}
```

**Common error response `400`**
```json
{ "error": "<reason>" }
```

Contract-level errors are surfaced in the `400` response body as the `error` string from the Soroban simulation. See [error-reference.md](error-reference.md) for the full list of contract error codes.

---

#### `POST /api/transactions/apply`

Build a transaction to call `apply_for_issue` on the contract.

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `contributor` | string | Yes | Stellar address of the contributor |
| `org_id` | string | Yes | Organisation ID |
| `issue_id` | number | Yes | Issue ID |
| `sequence` | string | Yes | Current sequence number of the contributor's account |

**Example request**
```json
{
  "contributor": "GBFZB4ALICEXK2QRSUVWXY3ZCDEJHI4JKLMNO5PQRST6UVWXYTEST",
  "org_id": "rust_foundation",
  "issue_id": 1024,
  "sequence": "123456789"
}
```

---

#### `POST /api/transactions/withdraw`

Build a transaction to call `withdraw_application`.

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `contributor` | string | Yes | Stellar address of the contributor |
| `org_id` | string | Yes | Organisation ID |
| `issue_id` | number | Yes | Issue ID |
| `sequence` | string | Yes | Current sequence number |

---

#### `POST /api/transactions/assign`

Build a transaction to call `assign_issue`. Requires a maintainer signer.

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `maintainer` | string | Yes | Stellar address of the maintainer |
| `contributor` | string | Yes | Stellar address of the contributor |
| `org_id` | string | Yes | Organisation ID |
| `issue_id` | number | Yes | Issue ID |
| `sequence` | string | Yes | Current sequence number of the maintainer's account |

---

#### `POST /api/transactions/complete`

Build a transaction to call `complete_assignment`.

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `maintainer` | string | Yes | Stellar address of the maintainer |
| `contributor` | string | Yes | Stellar address of the contributor |
| `org_id` | string | Yes | Organisation ID |
| `issue_id` | number | Yes | Issue ID |
| `sequence` | string | Yes | Current sequence number |

---

#### `POST /api/transactions/revoke`

Build a transaction to call `revoke_assignment`.

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `maintainer` | string | Yes | Stellar address of the maintainer |
| `contributor` | string | Yes | Stellar address of the contributor |
| `org_id` | string | Yes | Organisation ID |
| `issue_id` | number | Yes | Issue ID |
| `sequence` | string | Yes | Current sequence number |

---

### Org Statistics

#### `GET /orgs/:org_id/stats`

Returns aggregated activity statistics for an organisation over a rolling time window.

**Auth:** Valid API key required (`Authorization: Bearer <key>`)

**Path parameters**

| Parameter | Type | Description |
|---|---|---|
| `org_id` | string | Registered organisation ID |

**Query parameters**

| Parameter | Type | Required | Default | Description |
|---|---|---|---|---|
| `period` | string | No | `7d` | Rolling window — `7d`, `30d`, or `90d` |

**Caching**

Results are cached in Redis for **15 minutes**. The response includes an `X-Cache: HIT` or `X-Cache: MISS` header to indicate cache status.

**Example request**
```
GET /orgs/stellar-oss/stats?period=30d
Authorization: Bearer <api-key>
```

**Response `200`**
```json
{
  "org_id": "stellar-oss",
  "period": "30d",
  "generated_at": "2026-08-28T16:00:00.000Z",
  "summary": {
    "total_applications": 142,
    "total_assignments": 89,
    "total_completions": 72,
    "total_revocations": 5,
    "unique_contributors": 38,
    "avg_time_to_assignment_hours": 18.5,
    "avg_time_to_completion_hours": 96.2
  },
  "daily": [
    {
      "date": "2026-07-30",
      "applications": 6,
      "assignments": 4,
      "completions": 3,
      "revocations": 0
    },
    {
      "date": "2026-07-31",
      "applications": 5,
      "assignments": 3,
      "completions": 2,
      "revocations": 1
    }
  ]
}
```

**Response `400`** — invalid period value
```json
{
  "error": "bad_request",
  "message": "Invalid period '14d'. Must be one of: 7d, 30d, 90d",
  "code": "INVALID_REQUEST"
}
```

**Response `401`** — missing or invalid API key
```json
{ "error": "invalid api key" }
```

**Response `404`** — org not registered
```json
{
  "error": "not_found",
  "message": "Org 'unknown-org' not found",
  "code": "NOT_FOUND"
}
```

**`summary` fields**

| Field | Type | Description |
|---|---|---|
| `total_applications` | number | Applications received in the period |
| `total_assignments` | number | Issues assigned in the period |
| `total_completions` | number | Assignments completed in the period |
| `total_revocations` | number | Assignments revoked in the period |
| `unique_contributors` | number | Distinct contributor addresses active in the period |
| `avg_time_to_assignment_hours` | number | Mean hours from application to assignment |
| `avg_time_to_completion_hours` | number | Mean hours from assignment to completion |

**`daily` array**

One entry per calendar day in the requested period, oldest first. Each entry has:

| Field | Type | Description |
|---|---|---|
| `date` | string | ISO date (`YYYY-MM-DD`) |
| `applications` | number | Applications received on this day |
| `assignments` | number | Issues assigned on this day |
| `completions` | number | Assignments completed on this day |
| `revocations` | number | Assignments revoked on this day |

---

### Contributors

#### `GET /api/contributors`

List registered contributors.

**Response `200`**
```json
[
  {
    "address": "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN",
    "name": "Alex",
    "reputation": 100,
    "created_at": "2026-01-01T00:00:00Z"
  }
]
```

---

### Events

#### `GET /api/events`

List contract events with pagination and filtering.

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `org_id` | string | — | Filter by organization ID |
| `event_type` | string | — | Filter by event type (`applied`, `withdrawn`, `assigned`, `completed`, `revoked`) |
| `limit` | integer | `50` | Maximum entries to return |
| `offset` | integer | `0` | Number of entries to skip |

**Response `200`**
```json
{
  "events": [],
  "pagination": {
    "total": 0,
    "limit": 50,
    "offset": 0,
    "has_more": false
  }
}
```

---

### Contributor Leaderboard

#### `GET /api/v1/leaderboard`

Contributor leaderboard ranked by completed assignments.

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `timeframe` | string | `all` | Time window for ranking (`week`, `month`, `all`) |
| `limit` | integer | `20` | Number of contributors to return (`1`–`100`) |
| `offset` | integer | `0` | Number of contributors to skip |

**Response `200`**
```json
{
  "leaderboard": [
    {
      "rank": 1,
      "contributor": "GA5W63S2GBKDV2GX2C5JJWDYYUO2WKZDPO7BAHNREUINNOAJCSOAK5EM",
      "completed_assignments": 42,
      "active_assignments": 2,
      "total_applications": 50,
      "organizations_count": 3
    }
  ],
  "timeframe": "all",
  "total": 1
}
```

**Errors:** `500`

---

### Audit Logs

#### `GET /api/v1/audit/logs`

Retrieve paginated audit log entries tracking administrative and security events.

**Auth:** Bearer token

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `event_type` | string | — | Filter by event type (`cap_update`, `maintainer_register`, `api_key_created`, `api_key_revoked`) |
| `actor` | string | — | Filter by admin address or actor |
| `limit` | integer | `50` | Maximum entries to return (`1`–`500`) |
| `offset` | integer | `0` | Number of entries to skip |

**Response `200`**
```json
{
  "logs": [
    {
      "id": 1,
      "event_type": "cap_update",
      "actor": "GDXYZ4RSAQE6SLNHXPK4KFHDPKQJKZWQIAMHUVBDKN7MNP3U2XVTEST",
      "ip_address": "127.0.0.1",
      "resource": "global_cap",
      "previous_value": 15,
      "new_value": 20,
      "metadata": {},
      "created_at": "2026-10-19T12:00:00Z"
    }
  ],
  "pagination": {
    "total": 1,
    "limit": 50,
    "offset": 0,
    "has_more": false
  }
}
```

**Errors:** `401`, `500`

---

### System & Documentation

#### `GET /docs`

Interactive Swagger UI documentation page.

**Response `200`** — Returns HTML documentation page.

