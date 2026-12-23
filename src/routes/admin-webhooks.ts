import { Router, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { pool } from '../db';
import { logAuditEvent, logger } from '../logger';
import redis from '../services/redis';
import { DLQ_KEY, dispatchToWebhook, WebhookPayload } from '../services/webhook-dispatcher';

const router = Router();
const DEFAULT_PAGE_SIZE = 100;
const MAX_PAGE_SIZE = 100;

interface DeadLetterRow {
  id: number;
  delivery_id: string | null;
  webhook_id: number;
  payload: WebhookPayload;
  last_error: string;
  attempts: number;
  last_status_code: number | null;
  last_response_body: string | null;
  created_at: string | Date;
  url: string;
  secret: string;
}

interface DeadLetterCursor {
  createdAt: string;
  id: number;
}

function parsePageSize(value: unknown): number | null {
  if (value === undefined) return DEFAULT_PAGE_SIZE;
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_PAGE_SIZE ? parsed : null;
}

function parseCursor(value: unknown): DeadLetterCursor | null | false {
  if (value === undefined) return null;
  if (
    typeof value !== 'string' ||
    value.length > 512 ||
    !/^[A-Za-z0-9_-]+$/.test(value)
  ) return false;

  try {
    if (Buffer.from(value, 'base64url').toString('base64url') !== value) return false;
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      !('createdAt' in parsed) ||
      !('id' in parsed) ||
      typeof parsed.createdAt !== 'string' ||
      typeof parsed.id !== 'number' ||
      !Number.isSafeInteger(parsed.id) ||
      parsed.id < 1 ||
      parsed.id > 2_147_483_647 ||
      !Number.isFinite(Date.parse(parsed.createdAt)) ||
      new Date(parsed.createdAt).toISOString() !== parsed.createdAt
    ) return false;

    return { createdAt: parsed.createdAt, id: parsed.id };
  } catch {
    return false;
  }
}

function encodeCursor(row: Pick<DeadLetterRow, 'created_at' | 'id'>): string {
  const createdAt = row.created_at instanceof Date
    ? row.created_at.toISOString()
    : new Date(row.created_at).toISOString();
  return Buffer.from(JSON.stringify({ createdAt, id: row.id }), 'utf8').toString('base64url');
}

function replayActor(req: Request): { id: string; ip?: string } {
  const authenticatedRequest = req as Request & { adminAddress?: string; adminUser?: string };
  return {
    id: authenticatedRequest.adminAddress ?? authenticatedRequest.adminUser ?? 'admin-token',
    ip: req.ip,
  };
}

function auditReplay(
  actor: { id: string; ip?: string },
  id: number,
  outcome: 'success' | 'failure',
  stage: 'accepted' | 'completed',
): void {
  logAuditEvent({
    action: 'webhook_replay',
    actor: { type: 'admin', ...actor },
    target: { type: 'webhook', id: String(id) },
    outcome,
    details: { stage },
  });
}

function requireAdmin(req: Request, res: Response): boolean {
  const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
  if (!token || !process.env.ADMIN_TOKEN || token !== process.env.ADMIN_TOKEN) {
    res.status(401).json({ error: 'unauthorized' });
    return false;
  }
  return true;
}

router.get('/dlq', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const limit = parsePageSize(req.query.limit);
  const cursor = parseCursor(req.query.cursor);
  if (limit === null || cursor === false) {
    return res.status(400).json({ error: 'invalid dead-letter pagination parameters' });
  }

  try {
    const cursorClause = cursor
      ? 'WHERE (created_at, id) < ($2::timestamptz, $3::integer)'
      : '';
    const params: unknown[] = [limit + 1];
    if (cursor) params.push(cursor.createdAt, cursor.id);

    const result = await pool.query<DeadLetterRow>(
      `SELECT id, delivery_id, webhook_id, payload, last_error, attempts, last_status_code,
              last_response_body, created_at, url
       FROM webhook_dead_letters
       ${cursorClause}
       ORDER BY created_at DESC, id DESC
       LIMIT $1`,
      params,
    );

    if (result.rows.length > 0 || cursor) {
      const hasMore = result.rows.length > limit;
      const entries = result.rows.slice(0, limit).map(({ secret: _secret, ...entry }) => entry);
      return res.json({
        queue: DLQ_KEY,
        entries,
        total: entries.length,
        nextCursor: hasMore ? encodeCursor(entries[entries.length - 1]) : null,
      });
    }
  } catch (error) {
    logger.error(
      { error: error instanceof Error ? error.message : String(error) },
      'Failed to query webhook dead-letter table',
    );
    if (cursor) {
      return res.status(500).json({ error: 'failed to inspect dead-letter queue' });
    }
  }

  try {
    const entries = await redis.lrange(DLQ_KEY, 0, limit - 1);
    return res.json({
      queue: DLQ_KEY,
      entries: entries.flatMap((entry) => {
        try {
          const { secret: _secret, ...safeEntry } = JSON.parse(entry) as DeadLetterRow;
          return [safeEntry];
        } catch {
          return [];
        }
      }),
      total: entries.length,
      nextCursor: null,
    });
  } catch {
    return res.status(500).json({ error: 'failed to inspect dead-letter queue' });
  }
});

router.post('/dlq/:id/replay', async (req: Request, res: Response) => {
  if (!requireAdmin(req, res)) return;

  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) {
    return res.status(400).json({ error: 'invalid dead-letter id' });
  }

  const actor = replayActor(req);
  let accepted = false;
  let completed = false;

  try {
    // Atomic claim; stale claims expire after five minutes so a crashed
    // operator request cannot permanently block recovery.
    const claim = await pool.query<DeadLetterRow>(
      `UPDATE webhook_dead_letters
       SET replay_claimed_at = NOW()
       WHERE id = $1
         AND (replay_claimed_at IS NULL OR replay_claimed_at < NOW() - INTERVAL '5 minutes')
       RETURNING id, delivery_id, webhook_id, payload, url, secret, attempts,
                 last_error, last_status_code, last_response_body, created_at`,
      [id],
    );
    const deadLetter = claim.rows[0];
    if (!deadLetter) {
      const exists = await pool.query('SELECT 1 FROM webhook_dead_letters WHERE id = $1', [id]);
      if (exists.rowCount === 0) return res.status(404).json({ error: 'dead-letter delivery not found' });
      return res.status(409).json({ error: 'dead-letter delivery is already being replayed' });
    }
    if (!deadLetter.url || !deadLetter.secret) {
      await pool.query('UPDATE webhook_dead_letters SET replay_claimed_at = NULL WHERE id = $1', [id]);
      return res.status(409).json({ error: 'dead-letter delivery cannot be replayed' });
    }

    const payload = typeof deadLetter.payload === 'string'
      ? JSON.parse(deadLetter.payload) as WebhookPayload
      : deadLetter.payload;
    let deliveryId = deadLetter.delivery_id;
    if (!deliveryId) {
      deliveryId = randomUUID();
      await pool.query(
        `INSERT INTO webhook_deliveries (id, webhook_id, event_key, payload, attempts, status)
         VALUES ($1, $2, $3, $4::jsonb, $5, 'dead')
         ON CONFLICT (webhook_id, event_key) DO NOTHING`,
        [deliveryId, deadLetter.webhook_id, `legacy-dlq:${id}`, JSON.stringify(payload), deadLetter.attempts],
      );
      const linked = await pool.query<{ id: string }>(
        `SELECT id FROM webhook_deliveries WHERE webhook_id = $1 AND event_key = $2`,
        [deadLetter.webhook_id, `legacy-dlq:${id}`],
      );
      deliveryId = linked.rows[0].id;
      await pool.query('UPDATE webhook_dead_letters SET delivery_id = $2 WHERE id = $1', [id, deliveryId]);
    }

    accepted = true;
    auditReplay(actor, id, 'success', 'accepted');

    const delivered = await dispatchToWebhook(
      deadLetter.webhook_id,
      deadLetter.url,
      deadLetter.secret,
      payload,
      { deliveryId, deadLetterId: id },
    );
    if (!delivered) {
      auditReplay(actor, id, 'failure', 'completed');
      completed = true;
      return res.status(502).json({ error: 'webhook replay failed; delivery remains in the dead-letter queue' });
    }

    await pool.query('DELETE FROM webhook_dead_letters WHERE id = $1', [id]);
    auditReplay(actor, id, 'success', 'completed');
    completed = true;
    return res.json({ id, replayed: true });
  } catch (error) {
    if (accepted && !completed) auditReplay(actor, id, 'failure', 'completed');
    logger.error(
      { id, error: error instanceof Error ? error.message : String(error) },
      'Failed to replay dead-letter delivery',
    );
    return res.status(500).json({ error: 'failed to replay dead-letter delivery' });
  }
});

export default router;