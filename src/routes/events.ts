/**
 * GET /api/events
 *
 * Query params:
 *   org_id      – filter by organisation
 *   contributor – filter by contributor address
 *   page        – 1-based page number (default: 1)
 *   limit       – results per page (default: 20, max: 100)
 *   cursor      – opaque keyset cursor returned in pagination.next_cursor
 *   event_type  – filter by topic
 *   start_date  – ISO timestamp lower bound
 *   end_date    – ISO timestamp upper bound
 */
import { Router, Request, Response } from 'express';
import { pool } from '../db';
import { subscribeToLiveEvents } from '../services/event-bus';

const router = Router();

type EventCursor = { ledger: number; id: number };

function parseQueryValue(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === 'string' ? value : null;
}

function parsePositiveInteger(value: string | undefined, fallback: number): number | null {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function encodeCursor(cursor: EventCursor, filterKey: string): string {
  return Buffer.from(JSON.stringify({ v: 1, ...cursor, filterKey }), 'utf8').toString('base64url');
}

function decodeCursor(value: string, filterKey: string): EventCursor | null {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length > 2048) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null) return null;
    const candidate = parsed as Record<string, unknown>;
    if (
      candidate.v !== 1 ||
      candidate.filterKey !== filterKey ||
      typeof candidate.ledger !== 'number' ||
      typeof candidate.id !== 'number' ||
      !Number.isSafeInteger(candidate.ledger) ||
      !Number.isSafeInteger(candidate.id) ||
      (candidate.ledger as number) < 0 ||
      (candidate.id as number) < 1
    ) return null;
    return { ledger: candidate.ledger as number, id: candidate.id as number };
  } catch {
    return null;
  }
}

router.get('/stream', (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  res.write(': connected\n\n');

  const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 15000);
  const unsubscribe = subscribeToLiveEvents((event) => {
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
  });

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

// GET /api/events with either page pagination or a filter-bound keyset cursor.
router.get('/', async (req: Request, res: Response) => {
  const query = req.query as Record<string, unknown>;
  const rawPage = parseQueryValue(query.page);
  const rawLimit = parseQueryValue(query.limit);
  const rawCursor = parseQueryValue(query.cursor);
  const org_id = parseQueryValue(query.org_id);
  const contributor = parseQueryValue(query.contributor);
  const event_type = parseQueryValue(query.event_type);
  const start_date = parseQueryValue(query.start_date);
  const end_date = parseQueryValue(query.end_date);
  const repeatedPagination = Array.isArray(query.page) || Array.isArray(query.limit);
  if (
    rawPage === null || rawLimit === null || rawCursor === null || org_id === null ||
    contributor === null || event_type === null || start_date === null || end_date === null
  ) {
    res.status(400).json({
      error: repeatedPagination ? 'invalid_pagination' : 'invalid_query',
      message: repeatedPagination
        ? 'page and limit must not be repeated'
        : 'query parameters must not be repeated',
    });
    return;
  }

  const cursorText = rawCursor;
  if (cursorText !== undefined && rawPage !== undefined) {
    res.status(400).json({ error: 'invalid_pagination', message: 'cursor cannot be combined with page' });
    return;
  }
  const page = parsePositiveInteger(rawPage ?? undefined, 1);
  const limit = parsePositiveInteger(rawLimit ?? undefined, 20);
  if (page === null || limit === null || limit > 100) {
    res.status(400).json({ error: 'invalid_pagination', message: 'page must be a positive safe integer; limit must be from 1 to 100' });
    return;
  }
  const offset = (page - 1) * limit;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(offset + limit)) {
    res.status(400).json({ error: 'invalid_pagination', message: 'page and limit produce an unsafe offset' });
    return;
  }

  const filterKey = JSON.stringify({
    org_id: org_id ?? null,
    contributor: contributor ?? null,
    event_type: event_type ?? null,
    start_date: start_date ?? null,
    end_date: end_date ?? null,
  });
  const cursor = cursorText === undefined ? null : decodeCursor(cursorText, filterKey);
  if (cursorText !== undefined && cursor === null) {
    res.status(400).json({ error: 'invalid_cursor', message: 'cursor is malformed or does not match the active filters' });
    return;
  }

  const conditions: string[] = [];
  const params: unknown[] = [];

  function push(val: unknown, clause: string) {
    params.push(val);
    conditions.push(clause.replace('?', `$${params.length}`));
  }

  if (org_id)      push(org_id,      'org_id = ?');
  if (contributor) push(contributor, 'contributor = ?');
  if (event_type)  push(event_type,  'event_type = ?');
  if (start_date)  push(new Date(start_date), 'timestamp >= ?');
  if (end_date)    push(new Date(end_date),   'timestamp <= ?');

  const filterWhere = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  try {
    const countRes = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM contract_events ${filterWhere}`,
      params,
    );
    const total = parseInt(countRes.rows[0]?.total ?? '0', 10);

    if (cursor) {
      const ledgerParam = params.length + 1;
      const idParam = params.length + 2;
      params.push(cursor.ledger, cursor.id);
      conditions.push(`(ledger_seq < $${ledgerParam} OR (ledger_seq = $${ledgerParam} AND id < $${idParam}))`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const limitParam = params.length + 1;
    const offsetParam = params.length + 2;
    const queryParams = cursor ? [...params, limit + 1] : [...params, limit, offset];

    const dataRes = await pool.query<{ ledger: number; id: number }>(
      `SELECT id, ledger_seq AS ledger, tx_hash, event_type AS topic, org_id, issue_id, contributor, timestamp AS created_at
         FROM contract_events
        ${where}
        ORDER BY ledger_seq DESC, id DESC
        LIMIT $${limitParam}${cursor ? '' : ` OFFSET $${offsetParam}`}`,
      queryParams,
    );

    const hasMore = cursor ? dataRes.rows.length > limit : offset + limit < total;
    const events = dataRes.rows.slice(0, limit);
    const lastEvent = events[events.length - 1];
    const nextCursor = hasMore && lastEvent
      ? encodeCursor({ ledger: lastEvent.ledger, id: lastEvent.id }, filterKey)
      : null;

    res.json({
      events,
      pagination: {
        total,
        limit,
        has_more: hasMore,
        next_cursor: nextCursor,
        ...(cursor ? {} : {
          page,
          offset,
          total_pages: Math.ceil(total / limit),
        }),
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'internal server error';
    res.status(500).json({ error: msg });
  }
});

export default router;
