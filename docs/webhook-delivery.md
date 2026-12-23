# Outbound webhook delivery

Assignment webhooks are signed with `X-WG-Signature` and include `X-WG-Event`.
Each logical delivery also carries:

- `X-WG-Delivery-Id`: a persisted UUID unique to the event and destination.
  Automatic retries and dead-letter replay reuse the same ID. Receivers should
  store it and treat repeats as the same logical delivery.
- `X-WG-Attempt`: the monotonically increasing attempt number persisted before
  each request. A replay continues the count after process restarts; it does
  not create a new logical delivery ID.

A different registered webhook destination receives its own delivery ID.
A failed delivery is retained in `webhook_dead_letters`. Administrators replay
it through the authenticated `/api/admin/webhooks/dlq/:id/replay` endpoint.
Replay claims are atomic: a concurrent request receives `409`; a failed replay
releases the claim, and a claim abandoned for five minutes can be reclaimed.
Missing delivery IDs return `404`. Older dead-letter rows are assigned a
persisted ID on their first replay.

For HTTP `429`, the dispatcher accepts `Retry-After` as delta seconds or an
HTTP date. It waits at least the local jittered backoff, up to the 60 second
retry ceiling. Invalid guidance falls back to local backoff. Each dispatch
attempt group keeps the configured five-attempt budget; a later manual replay
is a separate group and continues the persisted attempt numbering.
