# API Reference

WorkloadGovernor exposes two interfaces:

1. **Soroban contract functions** — called directly on-chain via the Stellar CLI or an SDK.
2. **REST API** — a backend service that builds and simulates Soroban transactions, and exposes read queries over HTTP.

> **OpenAPI / Swagger UI:** When the service is running, interactive REST docs are available at `/docs`.

---

## HTTP rate limits

The backend uses Redis token buckets shared by all instances. Limits are applied per request IP for public and webhook paths, and per Stellar address for `apply` and `withdraw` paths:

| Request tier | Limit |
|---|---:|
| Public endpoints | 120 requests per minute |
| `apply` and `withdraw` | 30 requests per minute |
| Webhook paths | 300 requests per minute |

Contributor identity is read from the request body's `contributor`, `address`, `stellarAddress`, or `stellar_address` field, or the `X-Stellar-Address` header; if no address is supplied, the request IP is used. Responses include `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset`. Exceeded limits return HTTP 429 with `Retry-After`. When Redis is unavailable, the service logs a warning and applies process-local limits until Redis recovers.

## Admin webhook dead-letter queue

These endpoints require `Authorization: Bearer <ADMIN_TOKEN>`.

### `GET /api/admin/webhooks/dlq`

Returns a page of failed webhook deliveries ordered by creation time and ID, newest first.

| Query parameter | Type | Description |
|---|---|---|
| `limit` | integer | Page size from 1 to 100; defaults to 100. |
| `cursor` | string | Opaque cursor returned by the previous page. |

The response contains `entries`, `total` (number of entries in this page), and `nextCursor`. An empty final page has `entries: []` and `nextCursor: null`. Malformed cursors and invalid page sizes return HTTP 400. On the first page, an empty or unavailable database falls back to Redis and returns no continuation cursor.

### `POST /api/admin/webhooks/dlq/:id/replay`

Replays a dead-letter delivery. Accepted requests and their final success or failure are written to structured audit logs, correlated by delivery ID and authenticated actor context. Audit records omit webhook payloads, secrets, and bearer credentials. Unauthorized requests return HTTP 401 and are not dispatched.

---

## REST API — Streaming

### `GET /api/events/contract` — Contract event replay

Connect over SSE and send the last paging token in `Last-Event-ID` to resume. The server replays up to 500 events and queues up to 100 pending events per subscriber. On a `refresh` event, reload current state before reconnecting.

### `GET /api/events/stream` — Server-Sent Events (SSE)

Establishes a persistent HTTP connection over which the server pushes live contract events to the client in real time. Replaces the need for clients to poll `GET /api/orgs/:orgId/issues`.

**Query parameters**

| Parameter     | Type   | Required | Description |
|---------------|--------|----------|-------------|
| `orgId`       | string | No       | Filter events to a specific organisation. Omit to receive events for all orgs. |
| `contributor` | string | No       | Filter events to a specific contributor Stellar address (G…). |

**Response headers**

```
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache
Connection: keep-alive
X-Accel-Buffering: no
```

**Wire format**

Events are delivered in the standard SSE text format:

```
event: application_created
data: {"orgId":"stellar","issueId":42,"contributor":"GABCDEF...","createdAt":"2024-01-15T10:00:00.000Z"}

```

Keepalive comments are sent every 25 seconds to prevent reverse-proxy idle disconnects:

```
: heartbeat

```

**Event types**

| Event type             | Description |
|------------------------|-------------|
| `application_created`  | A contributor applied for an issue. |
| `issue_assigned`       | A maintainer assigned an issue to a contributor. |
| `assignment_completed` | An assignment was marked complete. |
| `assignment_revoked`   | An assignment was revoked by a maintainer. |
| `keepalive`            | Periodic heartbeat — no data payload. |

**Connection limits**

A maximum of **5 concurrent SSE connections per IP address** is enforced. Connections beyond this limit receive an `error` event with `{"error":"Too many concurrent SSE connections from this IP"}` and the stream is closed.

**Example — JavaScript EventSource**

```js
const stream = new EventSource(
  "/api/events/stream?orgId=stellar&contributor=GABCDEF..."
);

stream.addEventListener("application_created", (e) => {
  const payload = JSON.parse(e.data);
  console.log("New application:", payload);
});

stream.addEventListener("error", () => {
  console.warn("SSE connection lost — EventSource will reconnect automatically");
});
```

**Example — curl**

```bash
curl -N "https://api.example.com/api/events/stream?orgId=stellar"
```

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

### `get_org_assignment_limit`

**Type:** Read-only · No authentication required

**Description**

Returns the effective maximum number of active assignments a contributor may hold within the specified organization. The current contract applies the same limit to every organization (`ORG_ASSIGNMENT_LIMIT = 4`); changing the global pending-application cap does not change this assignment limit.
Returns the active-assignment ceiling enforced by `assign_issue` for the specified organization. The current limit is constant across organizations and independent of the governance-adjustable global application cap.

**Parameters**

| Name | Type | Description |
|---|---|---|
| `org_id` | `Symbol` | Organization whose assignment limit is queried. |

**Return value**

`u32` — currently `4`. Assignment enforcement uses the same contract helper as this query.
`u32` — currently `4`.

**Errors**

None — this function never panics.

**Stellar CLI example**

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network testnet \
  -- get_org_assignment_limit \
  --org_id rust_foundation
```

---

### `propose_cap_change`

**Type:** State-changing · Registered maintainer required

**Description**

Creates a governance proposal to change the global pending-application cap. A request matching the current effective cap is rejected before allocating a proposal ID or emitting a proposal event.

**Errors**

| Code | Variant | Condition |
|---|---|---|
| 4 | [`UnauthorizedMaintainer`](error-reference.md#error-4--unauthorizedmaintainer) | Caller is not a maintainer for `org_id` |
| 26 | [`RedundantCapProposal`](error-reference.md#redundantcapproposal-26) | Requested cap already matches the effective cap |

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

### Table of Contents & Navigation Index

- **Health:** [`GET /health`](#get-health)
- **Organizations:** [`GET /orgs`](#get-orgs), [`GET /orgs/{orgId}/cap`](#get-orgsorgidcap), [`PUT /orgs/{orgId}/cap`](#put-orgsorgidcap), [`GET /orgs/{orgId}/issues`](#get-orgsorgidissues), [`POST /orgs/{orgId}/issues`](#post-orgsorgidissues), [`GET /orgs/{orgId}/applications`](#get-orgsorgidapplications), [`POST /orgs/{orgId}/issues/{issueId}/apply`](#post-orgsorgidissuesissueidapply), [`DELETE /orgs/{orgId}/issues/{issueId}/apply`](#delete-orgsorgidissuesissueidapply), [`GET /orgs/{orgId}/assignments`](#get-orgsorgidassignments), [`GET /orgs/{orgId}/events`](#get-orgsorgidevents), [`GET /orgs/:org_id/stats`](#get-orgsorg_idstats)
- **Contributors:** [`GET /api/contributors`](#get-apicontributors), [`GET /api/contributors/:address`](#get-apicontributorsaddress), [`GET /api/contributors/:address/applications`](#get-apicontributorsaddressapplications), [`GET /api/contributors/:address/assignments`](#get-apicontributorsaddressassignments), [`GET /contributors/{address}/stats`](#get-contributorsaddressstats), [`GET /contributors/{address}/summary`](#get-contributorsaddresssummary)
- **Issues:** [`GET /api/issues`](#get-apiissues)
- **Transactions & Verification:** [`POST /verify-xdr`](#post-verify-xdr), [`POST /api/transactions/apply`](#post-apitransactionsapply), [`POST /api/transactions/withdraw`](#post-apitransactionswithdraw), [`POST /api/transactions/assign`](#post-apitransactionsassign), [`POST /api/transactions/complete`](#post-apitransactionscomplete), [`POST /api/transactions/revoke`](#post-apitransactionsrevoke)
- **Events & Leaderboard:** [`GET /api/events`](#get-apievents), [`GET /api/v1/leaderboard`](#get-apiv1leaderboard)
- **Admin & Audit:** [`GET /audit`](#get-audit), [`GET /admin/consistency`](#get-adminconsistency), [`POST /admin/consistency/remediate`](#post-adminconsistencyremediate), [`POST /api/admin/maintainers`](#post-apiadminmaintainers), [`GET /api/v1/audit/logs`](#get-apiv1auditlogs)

### Authentication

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
| `cursor` | string | — | Base64-encoded cursor (`<ledger>:<id>`) for cursor-based pagination |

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

**Errors:** `400` (invalid cursor), `401`, `404`, `500`

**Example: cURL**

```bash
curl -X GET "https://api.workload-governor.org/orgs/stellar/issues?limit=20&cursor=MTAwMDE6NDI=" \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Accept: application/json"
```

**Example: JavaScript / TypeScript (`fetch`)**

```typescript
const response = await fetch("https://api.workload-governor.org/orgs/stellar/issues?limit=20", {
  method: "GET",
  headers: {
    "Authorization": `Bearer ${token}`,
    "Accept": "application/json",
  },
});
const issues = await response.json();
```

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
| `cursor` | string | — | Base64-encoded cursor (`<ledger>:<id>`) for cursor-based pagination |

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

**Errors:** `400` (invalid cursor), `401`, `404`, `500`

**Example: cURL**

```bash
curl -X GET "https://api.workload-governor.org/orgs/stellar/applications?page=1&limit=20" \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Accept: application/json"
```

**Example: JavaScript / TypeScript (`fetch`)**

```typescript
const response = await fetch("https://api.workload-governor.org/orgs/stellar/applications?page=1&limit=20", {
  method: "GET",
  headers: {
    "Authorization": `Bearer ${token}`,
    "Accept": "application/json",
  },
});
const applications = await response.json();
```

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
| `cursor` | string | — | Base64-encoded cursor (`<ledger>:<id>`) for cursor-based pagination |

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

**Errors:** `400` (invalid cursor), `401`, `404`, `500`

**Example: cURL**

```bash
curl -X GET "https://api.workload-governor.org/orgs/stellar/assignments?limit=20" \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Accept: application/json"
```

**Example: JavaScript / TypeScript (`fetch`)**

```typescript
const response = await fetch("https://api.workload-governor.org/orgs/stellar/assignments?limit=20", {
  method: "GET",
  headers: {
    "Authorization": `Bearer ${token}`,
    "Accept": "application/json",
  },
});
const assignments = await response.json();
```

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
| `page` | integer | `1` | 1-based page number; positive safe integer. Cannot be combined with `cursor`. |
| `limit` | integer | `20` | Page size from `1` to `100` |
| `cursor` | string | — | Opaque continuation cursor returned in `pagination.next_cursor`; bound to the active filters. Omit `page` when continuing. |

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
    "page": 1,
    "limit": 20,
    "offset": 0,
    "total_pages": 1,
    "next_cursor": null,
    "has_more": false
  }
}
```

Malformed, repeated, fractional, suffixed, unsafe, or out-of-range `page` and `limit` values return `400` before the database is queried. The first page response can include `pagination.next_cursor`; pass it as `cursor` to fetch the next page without offset shifting when newer events arrive. Cursors are bound to `org_id`, `contributor`, `event_type`, `start_date`, and `end_date`; changing those filters, combining `cursor` with `page`, or supplying a malformed cursor returns `400`. **Other errors:** `500`.

---

#### `GET /api/events/stream` — live server-sent events

The live endpoint sends named SSE events for `cap_updated`, `assignment_created`, and `application_created`. The event name comes from the producer; the `data:` value is JSON encoded from that event’s payload. Payload fields depend on the producer, so clients should validate fields before using them. The server sends an initial `connected` comment and a `heartbeat` comment every 15 seconds. SSE comments keep the connection active but do not dispatch browser events.

Example frame (values are illustrative and sanitized):

```text
event: application_created
data: {"org_id":"example-org","issue_id":"123","contributor":"G…"}

```

Browser clients can use `EventSource`; close it during teardown. The browser reconnects after a dropped connection, but this endpoint does not emit event IDs or support `Last-Event-ID`, so reconnecting does not replay missed messages.

```ts
const stream = new EventSource(`${apiBase}/api/events/stream`);
const onApplication = (event: Event) => {
  const payload = JSON.parse((event as MessageEvent<string>).data);
  refreshApplicationState(payload);
};

stream.addEventListener('application_created', onApplication);

// Call during component teardown or when the consumer is no longer needed.
function closeStream() {
  stream.removeEventListener('application_created', onApplication);
  stream.close();
}
```

To recover after a disconnect, query the persisted event list at `GET /api/events?page=1&limit=100` (optionally filter with `org_id`, `contributor`, `event_type`, `start_date`, or `end_date`) and refresh the affected application or assignment from its normal read endpoint. The list is paginated newest-first; walk pages as needed and reconcile against current resource state because the live stream has no cursor or replay guarantee. A clean checkout needs the API service and its configured database running to use the history endpoint.

The contributor-specific stream is mounted at `GET /api/v1/contributors/{address}/events/stream` (also available under `/api/contributors/{address}/events/stream`). It has the same heartbeat, teardown, and replay limitations.

---

#### `GET /api/events/counts/by-ledger`

Return event counts for a bounded sequence of inclusive ledger buckets. Empty intervals are included with an event count of zero. Each bucket begins at `start_ledger + n × bucket_width`; its end is the next bucket boundary minus one, capped at `end_ledger`.

**Query parameters**

| Parameter | Required | Description |
|---|---|---|
| `start_ledger` | yes | First ledger, inclusive; integer from 1 to 2,147,483,647. |
| `end_ledger` | yes | Final ledger, inclusive; must be at least `start_ledger`. |
| `bucket_width` | yes | Positive integer number of ledgers per bucket. |
| `org_id` | no | Restrict counts to one organization. |
| `contributor` | no | Restrict counts to one contributor address. |
| `event_type` | no | Restrict counts to one event type. |

The range may produce at most 1,000 buckets; larger requests return `400` before querying the database.

**Response `200`**

```json
{
  "start_ledger": 1,
  "end_ledger": 10,
  "bucket_width": 3,
  "buckets": [
    { "start_ledger": 1, "end_ledger": 3, "event_count": 3 },
    { "start_ledger": 4, "end_ledger": 6, "event_count": 0 },
    { "start_ledger": 7, "end_ledger": 9, "event_count": 0 },
    { "start_ledger": 10, "end_ledger": 10, "event_count": 1 }
  ]
}
```

Invalid, repeated, or missing range parameters return `400`; database failures return `500`.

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

The live event stream also sends a `server_shutdown` event with
`{"reconnect":true}`, a bounded SSE `retry` interval, and then closes during
graceful shutdown. New stream requests receive `503 server_draining` and
`Retry-After: 5`. `SHUTDOWN_TIMEOUT_MS` configures the HTTP shutdown deadline
(1–30 seconds; default 10 seconds); remaining sockets close at that deadline.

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

Validate a base64-encoded signed Stellar transaction envelope without submitting it. The endpoint checks that the XDR is well-formed, targets the configured contract ID, is within its `timeBounds`, enforces the 64 KB size limit, and verifies the transaction network against the target network passphrase.

**Auth:** None

**Request body**

| Field | Type | Required | Description |
|---|---|---|---|
| `xdr` | string | Yes | Base64-encoded signed transaction envelope (max 64 KB) |
| `network` | string | No | Target network (`testnet` or `mainnet`; default: `testnet`) |

**Response `200` — valid**
```json
{
  "valid": true,
  "hash": "3b1a8d0f8c2e6b7a9f0e1d2c3b4a5f6e7d8c9b0a1f2e3d4c5b6a7f8e9d0c1b2a",
  "fee": "100",
  "source": "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN",
  "sequence": "12345678",
  "operationCount": 1,
  "operations": [
    { "type": "invokeHostFunction", "source": null }
  ],
  "network": "testnet"
}
```

**Response `200` — fee bump transaction**
```json
{
  "valid": true,
  "hash": "9c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6d5c4b3a2f1e0d9c8b",
  "fee": "200",
  "source": "GB7B5432ABCD1234EFGH5678IJKL9012MNOP3456QRST7890UVWX",
  "type": "fee_bump",
  "network": "testnet"
}
```

**Errors**

| Status | Error Code | Description |
|---|---|---|
| `400` | `invalid_xdr` | Provided XDR is malformed or invalid base64 |
| `400` | `network_mismatch` | Transaction network passphrase does not match requested network |
| `413` | `payload_too_large` | XDR envelope exceeds maximum allowed size of 64 KB (65,536 bytes) |
| `429` | `rate_limited` | Rate limit exceeded (10 requests per minute per IP) |
| `500` | `internal_server_error` | Internal server or verification error |

**Example: cURL**

```bash
curl -X POST "https://api.workload-governor.org/api/verify-xdr" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -d '{
    "xdr": "AAAAAgAAAAAB2KM2AAAAAGAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN...",
    "network": "testnet"
  }'
```

**Example: JavaScript / TypeScript (`fetch`)**

```typescript
const response = await fetch("https://api.workload-governor.org/api/verify-xdr", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "Accept": "application/json",
  },
  body: JSON.stringify({
    xdr: base64XdrEnvelope,
    network: "testnet",
  }),
});

if (response.status === 413) {
  throw new Error("Transaction XDR exceeds 64 KB limit");
} else if (response.status === 400) {
  const err = await response.json();
  throw new Error(`Invalid XDR: ${err.message}`);
} else if (!response.ok) {
  throw new Error(`Verification request failed: ${response.status}`);
}

const result = await response.json();
console.log(`Transaction valid=${result.valid}, hash=${result.hash}, fee=${result.fee}`);
```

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

#### `POST /api/issues/:org_id/bulk-lookup`

Resolve up to 100 issue IDs within one organisation using one bounded lookup.
The request must contain between 1 and 100 positive integer IDs. Duplicate IDs
are retained in the response in their original positions; unknown IDs are
returned explicitly with `issue: null`. A list larger than 100 is rejected with
`400` before any database query is made.

**Auth:** None

**Example request**
```json
POST /api/issues/stellar-org/bulk-lookup
{ "issue_ids": [12, 19, 12, 999999] }
```

**Response `200`**
```json
{
  "org_id": "stellar-org",
  "results": [
    { "id": 12, "issue": { "id": 12, "org_id": "stellar-org", "title": "...", "status": "open", "created_at": "..." } },
    { "id": 19, "issue": { "id": 19, "org_id": "stellar-org", "title": "...", "status": "open", "created_at": "..." } },
    { "id": 12, "issue": { "id": 12, "org_id": "stellar-org", "title": "...", "status": "open", "created_at": "..." } },
    { "id": 999999, "issue": null }
  ]
}
```

**Errors:** `400` for invalid or oversized ID lists; `500` for lookup failures.

---

### Contributors

#### `GET /api/contributors/:address`

Query a contributor's current application workload, completed tasks, active organizations, and remaining quota. This endpoint provides frontend developers and third-party dashboards with a consolidated profile payload to inspect workload gauges, active assignments, and global application limits.

**Auth:** None

**Path parameters**

| Parameter | Type | Required | Description |
|---|---|---|---|
| `address` | string | Yes | Stellar G-address of the contributor (e.g. `GB7B5432...`) |

**Response `200`**
```json
{
  "address": "GB7B5432ABCD1234EFGH5678IJKL9012MNOP3456QRST7890UVWX",
  "globalPendingApplications": 7,
  "globalCap": 15,
  "remainingQuota": 8,
  "activeAssignmentsCount": 2,
  "organizations": [
    { "orgId": "stellar", "activeAssignments": 1, "orgCap": 4 }
  ],
  "completedAssignmentsTotal": 14
}
```

**Errors**

| Status | Code | Description |
|---|---|---|
| `400` | `INVALID_ADDRESS` | Invalid Stellar address format |
| `404` | `NOT_FOUND` | Contributor not found or has no recorded activity |
| `500` | `INTERNAL_SERVER_ERROR` | Internal server or database error |

**Example: cURL**

```bash
curl -X GET "https://api.workload-governor.org/api/contributors/GB7B5432ABCD1234EFGH5678IJKL9012MNOP3456QRST7890UVWX" \
  -H "Accept: application/json"
```

**Example: JavaScript / TypeScript (`fetch`)**

```typescript
const address = "GB7B5432ABCD1234EFGH5678IJKL9012MNOP3456QRST7890UVWX";
const response = await fetch(`https://api.workload-governor.org/api/contributors/${encodeURIComponent(address)}`, {
  method: "GET",
  headers: {
    "Accept": "application/json",
  },
});

if (response.status === 400) {
  throw new Error("Invalid Stellar address provided");
} else if (response.status === 404) {
  throw new Error("Contributor not found");
} else if (!response.ok) {
  throw new Error(`Failed to fetch contributor profile: ${response.status}`);
}

const profile = await response.json();
console.log(`Contributor ${profile.address} has ${profile.globalPendingApplications}/${profile.globalCap} applications`);
```

---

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

An optional `org_id` scopes the result to one organization. Organization IDs
must contain 1–100 ASCII letters, digits, underscores, or hyphens and begin
with a letter or digit. Invalid values return `400 invalid_org_id`. Requests
without pagination parameters retain the array response. Supplying `page` or
`limit` returns `{ items, page, limit, total, total_pages, has_more }`; the
organization filter is applied to both `items` and `total`. `page` defaults to
`1`; `limit` defaults to `20` and is capped at `100`.

Example: `GET /api/contributors/{address}/assignments?org_id=org_stellar_001&page=1&limit=20`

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
| `page` | integer | `1` | 1-based page number; cannot be combined with `cursor` |
| `limit` | integer | `20` | Page size from `1` to `100` |
| `cursor` | string | — | Opaque cursor tied to active filters |

**Response `200`**
```json
{
  "events": [],
  "pagination": {
    "total": 0,
    "limit": 50,
    "offset": 0,
    "next_cursor": null,
    "has_more": false
  }
}
```

---

### Contributor Leaderboard

#### `GET /api/v1/leaderboard`

Returns contributors and organizations ranked by completed assignments.
For community dashboards, use `org_id` to scope results to one organization.

| Parameter | Type | Default | Description |
|---|---|---|---|
| `timeframe` | string | `all` | Time window (`week`, `month`, `all`) |
| `limit` | integer | `20` | Maximum number of rows (`1`–`100`) |
| `org_id` | string | — | Optional organization filter |

**Response `200`**

```json
{
  "leaderboard": [
    {
      "contributor": "GA5W63S2GBKDV2GX2C5JJWDYYUO2WKZDPO7BAHNREUINNOAJCSOAK5EM",
      "org_id": "stellar-core",
      "completed_count": "42"
    }
  ],
  "timeframe": "all",
  "limit": 20
}
```

`completed_count` is returned as a decimal string from PostgreSQL.

```bash
curl "${API_BASE_URL%/}/api/v1/leaderboard?timeframe=month&limit=10"
```

**Errors:** `500`

---

### Audit Logs

#### `GET /api/v1/audit/logs`

Query tamper-evident governance and compliance audit log entries. Each audit log record is part of a cryptographically linked SHA-256 hash chain providing non-repudiation for SOC 2 and institutional audits.

> [!IMPORTANT]
> **Authentication Required:** This endpoint requires administrative privileges. Requesters must provide `Authorization: Bearer <ADMIN_KEY>` or valid Ed25519 admin signature headers (`X-Admin-Address`, `X-Admin-Signature`, `X-Admin-Timestamp`). Unauthenticated or invalid requests will be rejected with HTTP 401 or 403.

**Auth:** Bearer token (`Authorization: Bearer <ADMIN_KEY>`)

**Query parameters**

| Parameter | Type | Default | Description |
|---|---|---|---|
| `event_type` / `action` | string | — | Filter by audit event type (`cap_update`, `maintainer_register`, `api_key_created`, `api_key_revoked`) |
| `actor` | string | — | Filter by admin address or actor public key (Stellar G-address) |
| `startDate` | string | — | ISO-8601 timestamp filter for log entry creation lower bound |
| `endDate` | string | — | ISO-8601 timestamp filter for log entry creation upper bound |
| `limit` | integer | `50` | Maximum entries to return (`1`–`500`) |
| `offset` | integer | `0` | Number of entries to skip for pagination |

#### Cryptographic Hash Chain Structure

Every audit log entry contains hash chain fields to ensure integrity and prevent silent retroactive alteration:

- **`prev_hash`** (string): SHA-256 hash of the immediately preceding audit log record (the initial entry links to `GENESIS_HASH`).
- **`entry_hash`** (string): SHA-256 digest calculated over `${prev_hash}|${event_type}|${actor}|${resource}|${previous_value}|${new_value}|${created_at}`.
- **`signature`** (string, optional): Ed25519 digital signature proving cryptographic authority of the action.

**cURL Example**
```bash
curl -X GET "https://api.workloadgovernor.org/api/v1/audit/logs?event_type=cap_update&limit=20" \
  -H "Authorization: Bearer s3cr3t-adm1n-k3y" \
  -H "Accept: application/json"
```

**JavaScript Fetch Example**
```javascript
const response = await fetch("https://api.workloadgovernor.org/api/v1/audit/logs?limit=25", {
  headers: {
    "Authorization": "Bearer " + process.env.ADMIN_API_KEY,
    "Accept": "application/json"
  }
});
const data = await response.json();
console.log(`Retrieved ${data.logs.length} audit logs. Total: ${data.pagination.total}`);
```

**Response `200`**
```json
{
  "logs": [
    {
      "id": 42,
      "event_type": "cap_update",
      "actor": "GDXYZ4RSAQE6SLNHXPK4KFHDPKQJKZWQIAMHUVBDKN7MNP3U2XVTEST",
      "ip_address": "192.168.1.10",
      "resource": "global_cap",
      "previous_value": 15,
      "new_value": 20,
      "metadata": {
        "reason": "Quarterly governance capacity expansion",
        "proposalId": "PROP-2026-04"
      },
      "created_at": "2026-11-20T14:32:00.000Z",
      "prev_hash": "a1b2c3d4e5f67890abcdef1234567890abcdef1234567890abcdef1234567890",
      "entry_hash": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      "signature": "3045022100e4b8..."
    }
  ],
  "pagination": {
    "total": 1,
    "limit": 20,
    "offset": 0,
    "hasMore": false
  }
}
```

**Errors:**
- `400 Bad Request`: Invalid query parameters or date formats.
- `401 Unauthorized`: Missing or malformed `Authorization` header.
- `403 Forbidden`: Provided credentials do not possess administrative audit rights.
- `500 Internal Server Error`: Database failure or hash verification fault.

---

### System & Documentation

#### `GET /docs`

Interactive Swagger UI documentation page.

**Response `200`** — Returns HTML documentation page.

