/**
 * webhook-dispatcher.ts
 *
 * Fires signed HTTP POST requests to org-registered webhook URLs whenever
 * an assignment state changes (created, completed, revoked).
 *
 * Features (issue #843):
 *  - HMAC-SHA256 signature in X-WG-Signature header
 *  - Retry queue: up to 5 attempts with exponential backoff + full jitter
 *    t = min(MAX_DELAY, BASE_DELAY * 2^attempt + rand_jitter)
 *    where rand_jitter = Math.random() * BASE_DELAY * 2^attempt
 *  - Dead-letter Redis queue `dlq:webhooks` on final failure (LPUSH)
 *  - Dead-letter table insert on final failure (webhook_dead_letters)
 */

import crypto, { randomUUID } from 'crypto';
import { pool } from '../db';
import redis from './redis';
import { webhookDeliveriesTotal, webhookDeliveryFailuresTotal } from '../metrics';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface WebhookPayload {
  event: string;
  org_id: string;
  issue_id: number;
  contributor: string;
  ledger: number;
  timestamp: string;
}

export type AssignmentEventType =
  | 'assignment.created'
  | 'assignment.completed'
  | 'assignment.revoked';

export interface DispatchContext {
  deliveryId?: string;
  deadLetterId?: number;
}

export interface DlqEntry {
  delivery_id?: string;
  webhook_id: number;
  url: string;
  payload: WebhookPayload;
  last_error: string;
  attempts: number;
  failed_at: string;
}

// ---------------------------------------------------------------------------
// HMAC signature
// ---------------------------------------------------------------------------

/**
 * Signs a JSON payload string with HMAC-SHA256.
 * Returns the header value: `sha256=<hex-digest>`
 */
export function signPayload(payload: string, secret: string): string {
  const hmac = crypto.createHmac('sha256', secret);
  hmac.update(payload);
  return `sha256=${hmac.digest('hex')}`;
}

// ---------------------------------------------------------------------------
// Backoff with full jitter
// ---------------------------------------------------------------------------

/** Maximum number of delivery attempts before moving to the DLQ. */
export const MAX_ATTEMPTS = 5;

/** Base delay in milliseconds for the backoff formula. */
const BASE_DELAY = 1_000;

/** Maximum delay cap in milliseconds. */
const MAX_DELAY = 60_000;

/** Redis key for the dead-letter queue. */
export const DLQ_KEY = 'dlq:webhooks';

/**
 * Computes the delay for attempt `attempt` (0-indexed) using full-jitter
 * exponential backoff:
 *
 *   cap   = min(MAX_DELAY, BASE_DELAY * 2^attempt)
 *   delay = random_between(0, cap)          ← full jitter
 *
 * Full jitter distributes retries more uniformly across the interval,
 * which reduces thundering-herd effects when many webhooks retry together.
 */
export function computeBackoffDelay(attempt: number): number {
  const cap = Math.min(MAX_DELAY, BASE_DELAY * Math.pow(2, attempt));
  return Math.random() * cap;
}

/** Parse Retry-After seconds or HTTP-date, clamped to the local retry ceiling. */
export function parseRetryAfter(value: string | null, nowMs = Date.now()): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  let requestedMs: number;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    requestedMs = Number(trimmed) * 1_000;
  } else {
    const retryAt = Date.parse(trimmed);
    if (!Number.isFinite(retryAt)) return null;
    requestedMs = Math.max(0, retryAt - nowMs);
  }
  if (!Number.isFinite(requestedMs) || requestedMs < 0) return null;
  return Math.min(MAX_DELAY, requestedMs);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---------------------------------------------------------------------------
// HTTP delivery with retry
// ---------------------------------------------------------------------------

/**
 * Attempt to deliver a payload to a single webhook endpoint.
 * Retries up to MAX_ATTEMPTS (5) times with exponential backoff + full jitter.
 * Logs each attempt with status code and response body.
 *
 * On final failure:
 *  1. Pushes a DLQ entry to Redis key `dlq:webhooks` (LPUSH).
 *  2. Writes a row to the `webhook_dead_letters` DB table.
 */
export async function dispatchToWebhook(
  webhookId: number,
  url: string,
  secret: string,
  payload: WebhookPayload,
  context: DispatchContext = {},
): Promise<boolean> {
  const body = JSON.stringify(payload);
  const signature = signPayload(body, secret);

  let lastError = '';
  let lastStatusCode: number | null = null;
  let lastResponseBody: string | null = null;
  let responseRetryAfter: string | null = null;
  let totalAttempts = 0;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    responseRetryAfter = null;
    let attemptNumber = attempt + 1;
    if (context.deliveryId) {
      try {
        const persisted = await pool.query<{ attempts: number }>(
          `UPDATE webhook_deliveries
           SET attempts = attempts + 1, status = 'sending', updated_at = NOW()
           WHERE id = $1 AND status <> 'delivered'
           RETURNING attempts`,
          [context.deliveryId],
        );
        if (!persisted.rows[0]) {
          lastError = 'delivery record missing or already completed';
          break;
        }
        attemptNumber = persisted.rows[0].attempts;
        totalAttempts = attemptNumber;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        break;
      }
    }
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-WG-Signature': signature,
        'X-WG-Event': payload.event,
      };
      if (context.deliveryId) {
        headers['X-WG-Delivery-Id'] = context.deliveryId;
        headers['X-WG-Attempt'] = String(attemptNumber);
      }
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body,
        // 10-second per-request timeout via AbortSignal (Node 18+)
        signal: AbortSignal.timeout(10_000),
      });

      let responseBody: string | null = null;
      try {
        responseBody = await response.text();
      } catch {
        // Ignore body read errors
      }

      console.log(
        `[WebhookDispatcher] Attempt ${attempt + 1}/${MAX_ATTEMPTS} for webhook #${webhookId}: ` +
        `status=${response.status} body=${responseBody?.substring(0, 200) ?? 'N/A'}`,
      );

      if (response.ok) {
        if (context.deliveryId) {
          await pool.query(
            `UPDATE webhook_deliveries SET status = 'delivered', last_error = NULL,
             last_status_code = $2, updated_at = NOW() WHERE id = $1`,
            [context.deliveryId, response.status],
          );
        }
        webhookDeliveriesTotal.labels(payload.org_id, payload.event).inc();
        return true;
      }

      lastError = `HTTP ${response.status} ${response.statusText}`;
      lastStatusCode = response.status;
      responseRetryAfter = response.headers.get('retry-after');
      lastResponseBody = responseBody?.substring(0, 1000) ?? null;
      if (context.deliveryId) {
        await pool.query(
          `UPDATE webhook_deliveries SET last_error = $2, last_status_code = $3,
           updated_at = NOW() WHERE id = $1`,
          [context.deliveryId, lastError, lastStatusCode],
        );
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      console.log(
        `[WebhookDispatcher] Attempt ${attempt + 1}/${MAX_ATTEMPTS} for webhook #${webhookId}: ` +
        `error=${lastError}`,
      );
    }

    // Backoff before next retry (skip after final attempt)
    if (attempt < MAX_ATTEMPTS - 1) {
      const localDelay = computeBackoffDelay(attempt);
      const retryAfter = lastStatusCode === 429
        ? parseRetryAfter(responseRetryAfter)
        : null;
      await sleep(Math.max(localDelay, retryAfter ?? 0));
    }
  }

  // ── All attempts exhausted — move to dead-letter queue ──────────────────

  console.error(
    `[WebhookDispatcher] All ${MAX_ATTEMPTS} attempts failed for webhook #${webhookId} → ${url}: ${lastError}`,
  );

  webhookDeliveryFailuresTotal.labels(payload.org_id, payload.event).inc();

  const dlqEntry: DlqEntry = {
    ...(context.deliveryId ? { delivery_id: context.deliveryId } : {}),
    webhook_id: webhookId,
    url,
    payload,
    last_error: lastError,
    attempts: context.deliveryId ? totalAttempts : MAX_ATTEMPTS,
    failed_at: new Date().toISOString(),
  };

  // 1. Push to Redis DLQ
  try {
    if (!context.deadLetterId) await redis.lpush(DLQ_KEY, JSON.stringify(dlqEntry));
  } catch (redisErr) {
    console.error('[WebhookDispatcher] Failed to push to Redis DLQ:', redisErr);
  }

  // 2. Persist terminal status and the replayable dead-letter record.
  try {
    if (context.deliveryId) {
      await pool.query(
        `UPDATE webhook_deliveries SET status = 'dead', last_error = $2,
         last_status_code = $3, updated_at = NOW() WHERE id = $1`,
        [context.deliveryId, lastError, lastStatusCode],
      );
    }
    if (context.deadLetterId) {
      await pool.query(
        `UPDATE webhook_dead_letters SET attempts = COALESCE((SELECT attempts FROM webhook_deliveries WHERE id = delivery_id), attempts),
         last_error = $2, last_status_code = $3, last_response_body = $4,
         replay_claimed_at = NULL WHERE id = $1`,
        [context.deadLetterId, lastError, lastStatusCode, lastResponseBody],
      );
    } else {
      await pool.query(
        `INSERT INTO webhook_dead_letters (webhook_id, payload, last_error, attempts, last_status_code, last_response_body, url, secret, delivery_id)
         VALUES ($1, $2::jsonb, $3, COALESCE((SELECT attempts FROM webhook_deliveries WHERE id = $9), $4), $5, $6, $7, $8, $9)
         ON CONFLICT (delivery_id) WHERE delivery_id IS NOT NULL DO UPDATE SET
           attempts = EXCLUDED.attempts, last_error = EXCLUDED.last_error,
           last_status_code = EXCLUDED.last_status_code, last_response_body = EXCLUDED.last_response_body`,
        [webhookId, body, lastError, MAX_ATTEMPTS, lastStatusCode, lastResponseBody, url, secret, context.deliveryId ?? null],
      );
    }
  } catch (dbErr) {
    console.error('[WebhookDispatcher] Failed to write dead letter to DB:', dbErr);
  }

  return false;
}

// ---------------------------------------------------------------------------
// High-level dispatch function
// ---------------------------------------------------------------------------

/**
 * Look up all webhooks registered for `orgId`, then fire the assignment
 * event payload to each one concurrently.
 *
 * This function never throws — failures are captured in the DLQ and
 * dead-letter table.
 */
export async function dispatchAssignmentEvent(
  eventType: AssignmentEventType,
  orgId: string,
  issueId: number,
  contributor: string,
  ledger: number,
): Promise<void> {
  let webhooks: Array<{ id: number; url: string; secret: string }>;

  try {
    const result = await pool.query<{ id: number; url: string; secret: string }>(
      `SELECT id, url, secret FROM org_webhooks WHERE org_id = $1`,
      [orgId],
    );
    webhooks = result.rows;
  } catch (err) {
    console.error('[WebhookDispatcher] Failed to query org_webhooks:', err);
    return;
  }

  if (webhooks.length === 0) {
    return; // No registered webhooks for this org
  }

  const payload: WebhookPayload = {
    event: eventType,
    org_id: orgId,
    issue_id: issueId,
    contributor,
    ledger,
    timestamp: new Date().toISOString(),
  };

  // Fire all webhooks concurrently; individual failures are handled inside
  // dispatchToWebhook and never propagate here.
  const eventIdentity = JSON.stringify([eventType, orgId, issueId, contributor, ledger]);
  await Promise.allSettled(webhooks.map(async (wh) => {
    const eventKey = `${eventIdentity}:${wh.id}`;
    const deliveryId = randomUUID();
    const persisted = await pool.query<{ id: string; attempts: number; status: string; payload: WebhookPayload | string }>(
      `INSERT INTO webhook_deliveries (id, webhook_id, event_key, payload)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (webhook_id, event_key) DO UPDATE SET updated_at = NOW()
       RETURNING id, attempts, status, payload`,
      [deliveryId, wh.id, eventKey, JSON.stringify(payload)],
    );
    const delivery = persisted.rows[0];
    if (!delivery || delivery.status === 'delivered' || delivery.status === 'dead') return;
    const stablePayload = typeof delivery.payload === 'string'
      ? JSON.parse(delivery.payload) as WebhookPayload
      : delivery.payload;
    await dispatchToWebhook(wh.id, wh.url, wh.secret, stablePayload, { deliveryId: delivery.id });
  }));
}
