# API key management and rotation

WorkloadGovernor has two separate backend credentials:

| Credential | Purpose | Where it is used |
|---|---|---|
| `ADMIN_TOKEN` | Protects administrative handlers | Server-side environment; send as `Authorization: Bearer <ADMIN_TOKEN>` to a handler that explicitly requires it |
| Generated API key | Identifies an integration and selects a rate-limit tier | Stored as a SHA-256 hash in `api_keys`; send as `Authorization: Bearer <API_KEY>` |
| Stellar admin keypair | Authorizes administrative contract transactions | Wallet/signer only; never place it in an API header or environment file shared with the browser |

The REST API key is not a Stellar key. The generated plaintext key is returned
once when created or rotated; the database stores only its hash.

## Key-management routes

| Operation | Path | Result |
|---|---|---|
| Create | `POST /api/api-keys` | Returns the new key, row ID, and expiry timestamp |
| Rotate | `POST /api/api-keys/:id/rotate` | Creates a replacement and records a grace deadline on the old row |
| Revoke | `DELETE /api/api-keys/:id` | Deletes a key immediately; the route returns `204` on success |

The current implementation mounts these routes after the generic API-key
middleware and each handler also checks `ADMIN_TOKEN`. Therefore the bearer
credential must pass both checks. Confirm the deployment has provisioned a
credential that satisfies both conditions before relying on key management;
there is no separate bootstrap bypass in the current route code. Missing,
invalid, or unauthorized credentials return `401`.

Expected authentication outcomes:

| Request credential | Expected result on a key-management route |
|---|---|
| No `Authorization` header | `401` from the route's admin check |
| `x-admin-token: ...` only | `401`; the handler reads the bearer `Authorization` header |
| Bearer value absent from `api_keys` | `401` from generic API-key middleware |
| Stored API key that does not equal `ADMIN_TOKEN` | `401` from the handler's admin check |
| Bearer value that passes both checks | Handler processes the requested operation |

Set `API_BASE` and `ADMIN_TOKEN` in a protected shell or secret manager before
using the examples. Do not put a real token directly in a command, ticket, or
shell history.

## Create an integration key

```bash
curl --fail-with-body --silent --show-error \
  -X POST "$API_BASE/api/api-keys" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"label":"issue-sync","ttl_days":90}'
```

The response includes `key`, `id`, and `expires_at`. Store the `key` directly
in the integration's secret manager and record the row ID and owner separately.
The API cannot retrieve the plaintext value later. The default lifetime is 90
days; a positive `ttl_days` value selects a custom lifetime.

## Rotate a key for a running integration

### 1. Inventory clients and prepare rollback

Record the old key ID, label, owning team, deployment locations, and a contact
for each client. Confirm that you can deploy a secret change and observe a
read-only API request from each client. Keep the old secret available in the
approved secret manager until the replacement is verified and the rollback
window ends.

### 2. Create the replacement

```bash
curl --fail-with-body --silent --show-error \
  -X POST "$API_BASE/api/api-keys/$OLD_KEY_ID/rotate" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"ttl_hours":1}'
```

The response contains the replacement `id`, one-time `key`, `old_key_id`,
`rotating_until`, and expiry. Capture the new plaintext only into the secret
manager. Never include the response in a ticket or terminal transcript.

### 3. Deploy and verify the replacement

Update one client at a time where possible. After each deployment, make a
read-only request such as `GET /api/events` from that client and confirm it
succeeds. Check that the old secret is no longer present in active client
configuration. A successful rotation response does not prove any client has
adopted the new key.

### 4. Keep the rollback point, then revoke

Before revocation, a failed client can be restored to the old secret while it
remains accepted; fix and redeploy the integration, then repeat verification.
After every client is healthy and the rollback period has ended, revoke the old
database key:

```bash
curl --fail-with-body --silent --show-error \
  -X DELETE "$API_BASE/api/api-keys/$OLD_KEY_ID" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

Revocation is immediate. If the wrong row is deleted, create and deploy a new
key; a deleted key cannot be restored.

## Overlap limitations

- The default `rotating_until` metadata is one hour. It can be changed with
  `API_KEY_ROTATION_GRACE_HOURS` or a positive request `ttl_hours` value.
- The current `apiKeyAuth` middleware checks the key hash and tier, but does
  not enforce `expires_at` or `rotating_until`. Treat those fields as metadata;
  the old key remains accepted until it is explicitly deleted or removed from
  the key table.
- Automatic expiry is not a substitute for the explicit revoke step. Track the
  old key until deletion is confirmed.
- If key-management calls return `401`, check the generic middleware and
  handler checks described above. Do not work around the check by placing an
  admin token in browser configuration.

## Storage and exposure

- Store API keys and `ADMIN_TOKEN` only in a server-side secret manager.
- Never commit them to `.env`, logs, CI output, incident reports, or source.
- Never put either credential in a `VITE_` or `NEXT_PUBLIC_` variable; those
  values are delivered to browsers.
- Rotate immediately if a key is exposed. Identify its database row, deploy a
  replacement, verify clients, and revoke the exposed row.

For on-chain signer rotation, see the separate
[admin key rotation runbook](runbooks/admin-key-rotation.md).
