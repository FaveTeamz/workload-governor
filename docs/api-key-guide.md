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

Attach an IAM policy that grants `secretsmanager:GetSecretValue` only to the
backend service's execution role. No human principal should have read access in
production.

### HashiCorp Vault

```bash
# Write the token
vault kv put secret/workload-governor/admin-token value="$ADMIN_TOKEN"

# Read it (e.g. from a deployment pipeline)
ADMIN_TOKEN=$(vault kv get -field=value secret/workload-governor/admin-token)
export ADMIN_TOKEN
```

### Summary — storage options

| Method | Suitable for | Notes |
|---|---|---|
| Environment variable | Local dev, simple VMs | Token lives in process memory; ensure no core dumps |
| `.env` file on disk | Single-server staging | Restrict permissions: `chmod 600 .env` |
| AWS Secrets Manager | Production (AWS) | Rotate without redeployment; audit trail via CloudTrail |
| HashiCorp Vault | Production (multi-cloud) | Dynamic secrets, fine-grained policies |
| GitHub Actions Secrets | CI/CD pipelines | Masked in logs; rotate after any public fork |

---

## Key Permissions and Scope

The `apiKeyAuth` middleware in `backend/src/app.ts` authenticates external organization maintainers and automated webhook publishers. It accepts authentication via `X-API-Key: <key>`, `Authorization: Bearer <key>`, or `x-admin-token: <key>`.

### Authentication & Authorization Specification (`apiKeyAuth`)

| Feature | Mechanism / Rule | Failure Status |
|---|---|---|
| Header formats | `X-API-Key: <key>`, `Authorization: Bearer <key>`, or `x-admin-token: <key>` | `401 Unauthorized` |
| Malformed Bearer | Empty tokens, missing scheme, or non-Bearer prefixes | `401 Unauthorized` |
| Non-ASCII characters | Keys must be printable ASCII (`\x20-\x7E`); Unicode and control chars rejected | `401 Unauthorized` |
| Expiration | Keys exceeding `expiresAt` timestamp rejected | `401 Unauthorized` |
| Revocation | Keys marked `revoked: true` rejected | `403 Forbidden` |
| Scope enforcement | Read-only keys blocked from mutation methods (`POST`, `PUT`, `PATCH`, `DELETE`) | `403 Forbidden` |
| Timing attack mitigation | SHA-256 fixed-length hashing + `crypto.timingSafeEqual` constant-time comparison | Constant time |
| Context decoration | Populates `req.org`, `req.apiKeyScopes`, and `req.rateLimitKey` | N/A |

**Endpoints gated by `apiKeyAuth`**

| Endpoint | Action |
|---|---|
| `POST /api/admin/maintainers` | Register a maintainer for an organisation |
| `DELETE /api/admin/maintainers/:address` | Deregister a maintainer |

Read endpoints (`GET /api/issues`, `GET /api/contributors/…`) do not require
the token.

**Access control recommendations**

- Grant the token only to automated systems (CI/CD, backend service) and
  designated operators.
- Do not paste the token into chat, email, or shared documents.
- Use separate tokens for staging and production environments — never share the
  same value across environments.
- If your deployment supports per-caller audit logging, route admin API calls
  through a proxy that logs the originating identity before forwarding with the
  token.

---

## Key Rotation Procedure

Rotate the `ADMIN_TOKEN` on a regular schedule and immediately after any
suspected compromise. A rotation replaces the live token with zero downtime by
using a brief overlap window.

### When to rotate

| Trigger | Action |
|---|---|
| Routine (every 90 days) | Planned rotation following this procedure |
| Personnel change | Rotate whenever someone with token access leaves |
| Token exposed in logs or source control | Immediate rotation — see [Compromised Key Response](#compromised-key-response) |
| Security audit finding | Rotate within 24 hours of confirmed finding |

### Rotation steps

1. Generate a new token:

   ```bash
   NEW_TOKEN=$(openssl rand -hex 32)
   echo "New token: $NEW_TOKEN"
   ```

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
