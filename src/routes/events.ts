/**
 * GET /api/events
 *
 * Query params:
 *   org_id      – filter by organisation
 *   contributor – filter by contributor address
 *   page        – 1-based page number (default: 1)
 *   limit       – results per page (default: 20, max: 100)
 *   event_type  – filter by topic
 *   start_date  – ISO timestamp lower bound
 *   end_date    – ISO timestamp upper bound
 */
import { Router, Request, Response } from 'express';
import { pool } from '../db';
import { subscribeToLiveEvents } from '../services/event-bus';
import { areEventStreamsDraining, registerEventStream } from '../services/event-streams';

const router = Router();
const MAX_LEDGER_BUCKETS = 1000;
const MAX_LEDGER_SEQUENCE = 2_147_483_647;

function parseLedger(value: unknown): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_LEDGER_SEQUENCE
    ? parsed
    : null;
}

router.get('/stream', (req: Request, res: Response) => {
  if (areEventStreamsDraining()) {
    res.setHeader('Retry-After', '5');
    res.status(503).json({ error: 'server_draining', message: 'Reconnect to another server instance.' });
    return;
  }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  const unregister = registerEventStream(res);
  if (!unregister) {
    res.setHeader('Retry-After', '5');
    res.status(503).json({ error: 'server_draining', message: 'Reconnect to another server instance.' });
    return;
  }
  res.flushHeaders();
  res.write(': connected\n\n');

  const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15000);
  const unsubscribe = subscribeToLiveEvents((event) => {
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
  });

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
    unregister();
  });
});

router.get('/counts/by-ledger', async (req: Request, res: Response) => {
  const query = req.query as Record<string, unknown>;
  const startLedger = parseLedger(query.start_ledger);
  const endLedger = parseLedger(query.end_ledger);
  const bucketWidth = parseLedger(query.bucket_width);
  const orgId = query.org_id;
  const contributor = query.contributor;
  const eventType = query.event_type;
  if (
    startLedger === null || endLedger === null || bucketWidth === null ||
    (orgId !== undefined && typeof orgId !== 'string') ||
    (contributor !== undefined && typeof contributor !== 'string') ||
    (eventType !== undefined && typeof eventType !== 'string')
  ) {
    res.status(400).json({
      error: 'invalid_ledger_range',
      message: 'start_ledger, end_ledger, and bucket_width must be single positive ledger integers',
    });
    return;
  }
  if (startLedger > endLedger) {
    res.status(400).json({ error: 'invalid_ledger_range', message: 'start_ledger must be at or before end_ledger' });
    return;
  }
  const bucketCount = Math.floor((endLedger - startLedger) / bucketWidth) + 1;
  if (bucketCount > MAX_LEDGER_BUCKETS) {
    res.status(400).json({ error: 'too_many_buckets', message: `range may contain at most ${MAX_LEDGER_BUCKETS} buckets` });
    return;
  }

  const params: unknown[] = [startLedger, endLedger, bucketWidth];
  const conditions = ['ledger_seq >= $1', 'ledger_seq <= $2'];
  function addFilter(value: unknown, column: string) {
    if (typeof value !== 'string' || value.length === 0) return;
    params.push(value);
    conditions.push(`${column} = $${params.length}`);
  }
  addFilter(orgId, 'org_id');
  addFilter(contributor, 'contributor');
  addFilter(eventType, 'event_type');

  try {
    const result = await pool.query<{
      bucket_start: string;
      bucket_end: string;
      event_count: string;
    }>(
      `WITH buckets AS (
         SELECT generate_series($1::bigint, $2::bigint, $3::bigint) AS bucket_start
       ), counts AS (
         SELECT $1::bigint + ((ledger_seq::bigint - $1::bigint) / $3::bigint) * $3::bigint AS bucket_start,
                COUNT(*)::text AS event_count
           FROM contract_events
          WHERE ${conditions.join(' AND ')}
          GROUP BY 1
       )
       SELECT buckets.bucket_start::text AS bucket_start,
              LEAST(buckets.bucket_start + $3::bigint - 1, $2::bigint)::text AS bucket_end,
              COALESCE(counts.event_count, '0') AS event_count
         FROM buckets
         LEFT JOIN counts USING (bucket_start)
        ORDER BY buckets.bucket_start`,
      params,
    );

    res.json({
      start_ledger: startLedger,
      end_ledger: endLedger,
      bucket_width: bucketWidth,
      buckets: result.rows.map((row) => ({
        start_ledger: Number(row.bucket_start),
        end_ledger: Number(row.bucket_end),
        event_count: Number(row.event_count),
      })),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'internal server error';
    res.status(500).json({ error: msg });
  }
});

// GET /api/events?org_id=&limit=&offset=&event_type=&start_date=&end_date=
router.get('/', async (req: Request, res: Response) => {
  const {
    org_id,
    contributor,
    event_type,
    start_date,
    end_date,
  } = req.query as Record<string, string | undefined>;

  const rawPage  = parseInt(String(req.query['page']  ?? '1'),  10);
  const rawLimit = parseInt(String(req.query['limit'] ?? '20'), 10);

  const page  = Math.max(rawPage,  1);
  const limit = Math.min(Math.max(rawLimit, 1), 100);
  const offset = (page - 1) * limit;

  const conditions: string[] = [];
  const params: unknown[] = [];

  function push(val: unknown, clause: string) {
    params.push(val);
    conditions.push(clause.replace('?', `$${params.length}`));
  }

  if (org_id)      push(org_id,      'org_id = ?');
  if (contributor) push(contributor, 'contributor = ?');
  if (event_type)  push(event_type,  'topic = ?');
  if (start_date)  push(new Date(start_date), 'created_at >= ?');
  if (end_date)    push(new Date(end_date),   'created_at <= ?');

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  try {
    const countRes = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM events ${where}`,
      params,
    );
    const total = parseInt(countRes.rows[0]?.total ?? '0', 10);

    const dataRes = await pool.query(
      `SELECT id, ledger, tx_hash, topic, org_id, issue_id, contributor, created_at
         FROM events
        ${where}
        ORDER BY ledger DESC, id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );

    res.json({
      events: dataRes.rows,
      pagination: {
        total,
        page,
        limit,
        offset,
        total_pages: Math.ceil(total / limit),
        has_more: offset + limit < total,
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'internal server error';
    res.status(500).json({ error: msg });
  }
});

export default router;
