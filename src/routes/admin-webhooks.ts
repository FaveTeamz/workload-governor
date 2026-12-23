import { Router, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { pool } from '../db';
import redis from '../services/redis';
import { DLQ_KEY, dispatchToWebhook, WebhookPayload } from '../services/webhook-dispatcher';

const router = Router();

interface DeadLetterRow {
  id: number;
  delivery_id: string | null;
  webhook_id: number;
  payload: WebhookPayload;
  last_error: string;
  attempts: number;
  last_status_code: number | null;
  last_response_body: string | null;
  created_at: string;
  url: string;
  secret: string;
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

  try {
    const result = await pool.query<DeadLetterRow>(
      `SELECT id, delivery_id, webhook_id, payload, last_error, attempts, last_status_code,
              last_response_body, created_at, url
       FROM webhook_dead_letters
       ORDER BY created_at DESC
       LIMIT $1`,
      [100],
    );

    if (result.rows.length > 0) {
      return res.json({ queue: DLQ_KEY, entries: result.rows, total: result.rows.length });
    }
  } catch {
    // Redis remains available as a fallback when the database is unavailable.
  }

  try {
    const entries = await redis.lrange(DLQ_KEY, 0, 99);
    return res.json({
      queue: DLQ_KEY,
      entries: entries.flatMap((entry) => {
        try {
          return [JSON.parse(entry) as Omit<DeadLetterRow, 'id' | 'created_at' | 'secret'>];
        } catch {
          return [];
        }
      }),
      total: entries.length,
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

    const delivered = await dispatchToWebhook(
      deadLetter.webhook_id,
      deadLetter.url,
      deadLetter.secret,
      payload,
      { deliveryId, deadLetterId: id },
    );
    if (!delivered) {
      return res.status(502).json({ error: 'webhook replay failed; delivery remains in the dead-letter queue' });
    }

    await pool.query('DELETE FROM webhook_dead_letters WHERE id = $1 AND replay_claimed_at IS NOT NULL', [id]);
    return res.json({ id, replayed: true });
  } catch {
    await pool.query('UPDATE webhook_dead_letters SET replay_claimed_at = NULL WHERE id = $1', [id]).catch(() => undefined);
    return res.status(500).json({ error: 'failed to replay dead-letter delivery' });
  }
});

export default router;