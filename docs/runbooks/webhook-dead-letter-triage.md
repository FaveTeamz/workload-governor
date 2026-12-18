# Webhook dead-letter triage

Use this runbook to decide whether a failed webhook is safe to replay. A
receiver may have processed a request even when WorkloadGovernor timed out
before reading its response; replay can therefore duplicate a side effect.

## Access and initial inspection

The endpoints are mounted at:

- `GET /api/admin/webhooks/dlq`
- `POST /api/admin/webhooks/dlq/:id/replay`

Both require `Authorization: Bearer <ADMIN_TOKEN>`. Store the token in a secret
manager and do not put it in a command literal or incident report.

List the queue, displaying only diagnostic metadata:

```bash
curl --fail-with-body --silent --show-error \
  "$API_BASE/api/admin/webhooks/dlq" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  | jq '.entries[] | {id, webhook_id, attempts, last_status_code, last_error, created_at}'
```

Do not copy `payload`, destination URLs, response bodies, or webhook signing
secrets into chat or tickets. If the response is empty, the queue may have
drained or the database/Redis storage may be unavailable.

## Decide whether replay is safe

1. Identify the failed receiver and event using its `webhook_id`, `last_error`,
   and status code. Check the receiver's logs and durable state for the event.
2. If the receiver applied the action, do not replay. Reconcile its response
   state with the integration owner and record the delivery as handled.
3. If the receiver did not apply the action, confirm that it is healthy and
   that its authentication and event handler are corrected.
4. If receiver-side evidence is unavailable or ambiguous, pause and contact
   the integration owner. A timeout is not proof that the receiver did nothing.

The delivery payload currently contains an event name, organization ID, issue
ID, contributor address, ledger, and timestamp. The request also includes
`X-WG-Event` and an `X-WG-Signature` HMAC. Receivers should verify the signature
and deduplicate using their own durable event identity before performing
non-idempotent work.

## Replay a confirmed-undelivered entry

Replay one database-backed entry by its integer ID:

```bash
curl --fail-with-body --silent --show-error \
  -X POST "$API_BASE/api/admin/webhooks/dlq/$DLQ_ID/replay" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

On success, the endpoint returns `{"id":…, "replayed":true}` and removes the
row from the database dead-letter table. Verify delivery in the receiver's
logs and durable state before closing the incident.

| Response | Meaning and next step |
|---|---|
| `200` with `replayed: true` | Dispatch succeeded. Confirm receiver-side processing and close the incident. |
| `400` | The ID is not a positive safe integer. Recheck the copied ID. |
| `401` | `ADMIN_TOKEN` is missing or invalid. Restore the secret through the approved secret store. |
| `404` | No database dead-letter row exists for that ID. Refresh the list and check whether the row was already handled. |
| `409` | Required delivery data is missing; do not reconstruct secrets by hand. Escalate to the webhook owner. |
| `502` | Dispatch failed; the row remains in the dead-letter table. Correct the receiver problem, then reassess duplicate risk before another replay. |
| `500` | The replay path failed unexpectedly. Check API/database logs and preserve the row for investigation. |

The list endpoint can fall back to Redis when the database query fails, while
the replay endpoint reads database rows only. If a Redis-only entry cannot be
replayed by ID, capture its redacted diagnostic metadata and escalate; do not
assume it has the same lifecycle as a database row.

## Closeout

- Record the event, receiver evidence, replay decision, and operator.
- Confirm a replayed event appears once in receiver-side durable state.
- If replay failed, leave the entry available and document the next action.
- Never attach `ADMIN_TOKEN`, signing secrets, bearer headers, or unredacted
  webhook payloads to the incident record.
