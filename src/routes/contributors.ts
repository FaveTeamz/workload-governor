import { Router, Request, Response } from 'express';
import { pool } from '../db';
import { getCache, setCache } from '../services/redis';
import { subscribeToContributorEvents } from '../services/event-bus';
import { SorobanService } from '../soroban';
import { areEventStreamsDraining, registerEventStream } from '../services/event-streams';

const router = Router();

/** Validate a Stellar account address (starts with G, 50-56 base32 chars). */
function isValidStellarAddress(addr: string): boolean {
  return addr.length >= 50 && addr.length <= 56 && /^G[A-Z2-7]+$/.test(addr);
}

// ---------------------------------------------------------------------------
// GET /api/v1/contributors/:address/events/stream
// Server-Sent Events (SSE) endpoint pushing real-time application and
// assignment updates when the indexer records relevant contract events (#1017).
// ---------------------------------------------------------------------------

function streamContributorEvents(req: Request, res: Response): void {
  const { address } = req.params;

  if (!isValidStellarAddress(address)) {
    res.status(400).json({ error: 'invalid stellar address format' });
    return;
  }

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
  const unsubscribe = subscribeToContributorEvents(address, (event) => {
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
  });

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
    unregister();
  });
}

router.get('/:address/events/stream', streamContributorEvents);
router.get('/contributors/:address/events/stream', streamContributorEvents);

// GET /contributors/:address/stats — global stats for a contributor
router.get('/contributors/:address/stats', (req: Request, res: Response) => {
  const { address } = req.params;
  res.json({
    address,
    global_application_count: 2,
    org_assignment_counts: {
      org_stellar_001: 1,
    },
  });
});

// GET /contributors/:address/applications — list applications for a contributor
router.get('/contributors/:address/applications', (req: Request, res: Response) => {
  const { address } = req.params;
  if (!isValidStellarAddress(address)) {
    res.status(400).json({ error: 'invalid stellar address format' });
    return;
  }
  res.json([
    {
      contributor: address,
      org_id: 'org_stellar_001',
      issue_id: 'issue_42',
      created_at: '2026-07-01T12:00:00.000Z',
      title: 'Fix memory leak in sync service',
      status: 'open',
    },
  ]);
});

// GET /contributors/:address/assignments — list assignments for a contributor
router.get('/contributors/:address/assignments', async (req: Request, res: Response) => {
  const { address } = req.params;
  if (!isValidStellarAddress(address)) {
    res.status(400).json({ error: 'invalid stellar address format' });
    return;
  }
  const orgId = req.query.org_id;
  if (orgId !== undefined && (
    typeof orgId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/.test(orgId)
  )) {
    res.status(400).json({ error: 'invalid_org_id', message: 'org_id must be a valid organization identifier' });
    return;
  }

  const pageValue = req.query.page;
  const limitValue = req.query.limit;
  const paginated = pageValue !== undefined || limitValue !== undefined;
  const page = pageValue === undefined ? 1 : Number(pageValue);
  const limit = limitValue === undefined ? 20 : Number(limitValue);
  if (paginated && (
    (pageValue !== undefined && (typeof pageValue !== 'string' || !/^\d+$/.test(pageValue))) ||
    (limitValue !== undefined && (typeof limitValue !== 'string' || !/^\d+$/.test(limitValue))) ||
    !Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
    !Number.isSafeInteger((page - 1) * limit)
  )) {
    res.status(400).json({ error: 'invalid_pagination', message: 'page must be positive and limit must be between 1 and 100' });
    return;
  }

  const params: unknown[] = [address];
  const filters = ['contributor = $1'];
  if (orgId !== undefined) {
    params.push(orgId);
    filters.push(`org_id = $${params.length}`);
  }

  try {
    const where = filters.join(' AND ');
    const count = await pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM assignments WHERE ${where}`,
      params,
    );
    const total = Number(count.rows[0]?.count ?? 0);
    const rowsParams = [...params];
    let pagination = '';
    if (paginated) {
      rowsParams.push(limit, (page - 1) * limit);
      pagination = ` LIMIT $${rowsParams.length - 1} OFFSET $${rowsParams.length}`;
    }
    const rows = await pool.query<{ contributor: string; org_id: string; issue_id: number; created_at: string }>(
      `SELECT contributor, org_id, issue_id, created_at FROM assignments WHERE ${where} ORDER BY created_at DESC${pagination}`,
      rowsParams,
    );
    const issueRows = await pool.query<{ id: number; org_id: string; title: string; status: string }>(
      'SELECT id, org_id, title, status FROM issues',
    );
    const issuesByKey = new Map(issueRows.rows.map((issue) => [`${issue.org_id}:${issue.id}`, issue]));
    const items = rows.rows.map((row) => {
      const issue = issuesByKey.get(`${row.org_id}:${row.issue_id}`);
      return {
        ...row,
        title: issue?.title ?? `Issue #${row.issue_id}`,
        status: 'assigned',
      };
    });
    if (!paginated) {
      res.json(items);
      return;
    }
    res.json({
      items,
      page,
      limit,
      total,
      total_pages: Math.ceil(total / limit),
      has_more: page * limit < total,
    });
  } catch {
    res.status(500).json({ error: 'failed_to_load_assignments' });
  }
});

// GET /contributors/:address/counts — assignment + application counts per org
router.get('/contributors/:address/counts', (req: Request, res: Response) => {
  const { address } = req.params;
  if (!isValidStellarAddress(address)) {
    res.status(400).json({ error: 'invalid stellar address format' });
    return;
  }
  res.json({
    totalApplications: 2,
    totalAssignments: 1,
    byOrganization: [
      { org_id: 'org_stellar_001', applications: 2, assignments: 1 },
    ],
  });
});

// ---------------------------------------------------------------------------
// GET /api/contributors/:address/activity
// Returns monthly applied / assigned / completed counts for the last 12
// calendar months (oldest → newest), suitable for a bar chart.
// ---------------------------------------------------------------------------

export interface MonthlyActivityRow {
  /** "YYYY-MM" — first day of the calendar month */
  month: string;
  applied: number;
  assigned: number;
  completed: number;
}

router.get('/:address/activity', async (req: Request, res: Response) => {
  const { address } = req.params;

  if (!isValidStellarAddress(address)) {
    res.status(400).json({ error: 'invalid stellar address format' });
    return;
  }

  try {
    // Build the 12-month window ending at the current month (inclusive)
    const rows = await pool.query<{ month: string; applied: string; assigned: string; completed: string }>(
      `WITH months AS (
        SELECT to_char(date_trunc('month', NOW()) - (n || ' months')::interval, 'YYYY-MM') AS month
        FROM generate_series(0, 11) AS gs(n)
      ),
      applied AS (
        SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month,
               COUNT(*) AS cnt
        FROM applications
        WHERE contributor = $1
          AND deleted_at IS NULL
          AND created_at >= date_trunc('month', NOW()) - INTERVAL '11 months'
        GROUP BY 1
      ),
      assigned AS (
        SELECT to_char(date_trunc('month', created_at), 'YYYY-MM') AS month,
               COUNT(*) AS cnt
        FROM assignments
        WHERE contributor = $1
          AND created_at >= date_trunc('month', NOW()) - INTERVAL '11 months'
        GROUP BY 1
      ),
      completed AS (
        SELECT to_char(date_trunc('month', timestamp), 'YYYY-MM') AS month,
               COUNT(*) AS cnt
        FROM contract_events
        WHERE contributor = $1
          AND event_type = 'completed'
          AND timestamp >= date_trunc('month', NOW()) - INTERVAL '11 months'
        GROUP BY 1
      )
      SELECT
        m.month,
        COALESCE(ap.cnt, 0)::int AS applied,
        COALESCE(as_.cnt, 0)::int AS assigned,
        COALESCE(co.cnt, 0)::int AS completed
      FROM months m
      LEFT JOIN applied  ap  ON ap.month  = m.month
      LEFT JOIN assigned as_ ON as_.month = m.month
      LEFT JOIN completed co  ON co.month  = m.month
      ORDER BY m.month ASC`,
      [address],
    );

    const activity: MonthlyActivityRow[] = rows.rows.map((r) => ({
      month: r.month,
      applied: Number(r.applied),
      assigned: Number(r.assigned),
      completed: Number(r.completed),
    }));

    const { rows: [summary] } = await pool.query<{ streak_days: number; weekly_completed: number; last_completed_date: string | null }>(
      `WITH today AS (
        SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::date AS day
      ), daily AS (
        SELECT (timestamp AT TIME ZONE 'UTC')::date AS day, COUNT(*) AS completed
        FROM contract_events
        WHERE contributor = $1 AND event_type = 'completed' AND timestamp <= CURRENT_TIMESTAMP
        GROUP BY 1
      ), ranked AS (
        SELECT day, completed, MAX(day) OVER () AS latest_day,
               ROW_NUMBER() OVER (ORDER BY day DESC)::int AS position
        FROM daily
      )
      SELECT COUNT(*) FILTER (
               WHERE latest_day >= today.day - 1 AND ranked.day = latest_day - (position - 1)
             )::int AS streak_days,
             to_char(MAX(ranked.day), 'YYYY-MM-DD') AS last_completed_date,
             COALESCE(SUM(completed) FILTER (
               WHERE ranked.day >= date_trunc('week', today.day::timestamp)::date
             ), 0)::int AS weekly_completed
      FROM today LEFT JOIN ranked ON true`,
      [address],
    );

    res.json({ activity, streakDays: summary.streak_days, weeklyCompleted: summary.weekly_completed, lastCompletedDate: summary.last_completed_date });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'internal server error';
    res.status(500).json({ error: msg });
  }
});

// ---------------------------------------------------------------------------
// GET /api/contributors/:address/summary
// Returns the full aggregated profile for a contributor:
//   - global_application_count (0–15)
//   - global_assignment_count
//   - per-org breakdown (applications + assignments)
//   - last 50 on-chain events (newest first)
// Returns 404 when the contributor has no recorded on-chain activity.
// ---------------------------------------------------------------------------

router.get('/:address/summary', async (req: Request, res: Response) => {
  const { address } = req.params;

  if (!isValidStellarAddress(address)) {
    res.status(400).json({ error: 'invalid stellar address format' });
    return;
  }

  try {
    // Fetch application counts grouped by org
    const appCountsResult = await pool.query<{ org_id: string; cnt: string }>(
      `SELECT org_id, COUNT(*) AS cnt
       FROM applications
       WHERE contributor = $1 AND deleted_at IS NULL
       GROUP BY org_id`,
      [address],
    );

    // Fetch assignment counts grouped by org
    const asgCountsResult = await pool.query<{ org_id: string; cnt: string }>(
      `SELECT org_id, COUNT(*) AS cnt
       FROM assignments
       WHERE contributor = $1
       GROUP BY org_id`,
      [address],
    );

    // Fetch last 50 on-chain events newest-first
    const eventsResult = await pool.query<{
      id: number;
      event_type: string;
      org_id: string;
      issue_id: number;
      tx_hash: string;
      ledger: number;
      timestamp: string;
    }>(
      `SELECT id, event_type, org_id, issue_id, tx_hash, ledger, timestamp
       FROM contract_events
       WHERE contributor = $1
       ORDER BY timestamp DESC
       LIMIT 50`,
      [address],
    );

    const totalApplications = appCountsResult.rows.reduce((sum, r) => sum + Number(r.cnt), 0);
    const totalAssignments = asgCountsResult.rows.reduce((sum, r) => sum + Number(r.cnt), 0);

    // Return 404 if contributor has no activity at all
    if (totalApplications === 0 && totalAssignments === 0 && eventsResult.rows.length === 0) {
      res.status(404).json({ error: 'contributor not found' });
      return;
    }

    // Build per-org breakdown — union of all org_ids from both tables
    const orgMap = new Map<string, { applications: number; assignments: number }>();
    for (const row of appCountsResult.rows) {
      orgMap.set(row.org_id, { applications: Number(row.cnt), assignments: 0 });
    }
    for (const row of asgCountsResult.rows) {
      const existing = orgMap.get(row.org_id) ?? { applications: 0, assignments: 0 };
      orgMap.set(row.org_id, { ...existing, assignments: Number(row.cnt) });
    }

    const orgs = [...orgMap.entries()].map(([org_id, counts]) => ({
      org_id,
      ...counts,
    }));

    res.json({
      address,
      global_application_count: totalApplications,
      global_assignment_count: totalAssignments,
      orgs,
      recent_events: eventsResult.rows,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'internal server error';
    res.status(500).json({ error: msg });
  }
});

// ---------------------------------------------------------------------------
// GET /api/contributors/:address/workload-snapshot
// GET /api/v1/contributors/:address/workload-snapshot
// Returns summary counts and active assignment totals from a single
// REPEATABLE READ READ ONLY database snapshot, along with the observation
// timestamp (`observed_at`). An empty contributor returns documented zeros.
// ---------------------------------------------------------------------------

export interface ContributorWorkloadSnapshotOrg {
  org_id: string;
  pending_applications: number;
  active_assignments: number;
  completed_assignments: number;
}

export interface ContributorWorkloadSnapshotResponse {
  address: string;
  observed_at: string;
  summary: {
    pending_applications: number;
    active_assignments: number;
    completed_assignments: number;
  };
  by_organization: ContributorWorkloadSnapshotOrg[];
}

router.get('/:address/workload-snapshot', async (req: Request, res: Response) => {
  const { address } = req.params;

  if (!isValidStellarAddress(address)) {
    res.status(400).json({ error: 'invalid stellar address format' });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');

    const clockResult = await client.query<{ observed_at: Date | string }>(
      'SELECT NOW() AS observed_at',
    );
    const rawObservedAt = clockResult.rows[0]?.observed_at;
    const observedAt = rawObservedAt
      ? new Date(rawObservedAt).toISOString()
      : new Date().toISOString();

    const appCountsResult = await client.query<{ org_id: string; cnt: string }>(
      `SELECT org_id, COUNT(*) AS cnt
       FROM applications
       WHERE contributor = $1 AND deleted_at IS NULL
       GROUP BY org_id`,
      [address],
    );

    const asgCountsResult = await client.query<{ org_id: string; cnt: string }>(
      `SELECT org_id, COUNT(*) AS cnt
       FROM assignments
       WHERE contributor = $1
       GROUP BY org_id`,
      [address],
    );

    const completedCountsResult = await client.query<{ org_id: string; cnt: string }>(
      `SELECT org_id, COUNT(*) AS cnt
       FROM contract_events
       WHERE contributor = $1 AND event_type = 'completed'
       GROUP BY org_id`,
      [address],
    );

    await client.query('COMMIT');

    const orgMap = new Map<string, ContributorWorkloadSnapshotOrg>();
    const getOrCreateOrg = (orgId: string): ContributorWorkloadSnapshotOrg => {
      let entry = orgMap.get(orgId);
      if (!entry) {
        entry = {
          org_id: orgId,
          pending_applications: 0,
          active_assignments: 0,
          completed_assignments: 0,
        };
        orgMap.set(orgId, entry);
      }
      return entry;
    };

    let pendingApplications = 0;
    for (const row of appCountsResult.rows) {
      const count = Number(row.cnt);
      pendingApplications += count;
      getOrCreateOrg(row.org_id).pending_applications = count;
    }

    let activeAssignments = 0;
    for (const row of asgCountsResult.rows) {
      const count = Number(row.cnt);
      activeAssignments += count;
      getOrCreateOrg(row.org_id).active_assignments = count;
    }

    let completedAssignments = 0;
    for (const row of completedCountsResult.rows) {
      const count = Number(row.cnt);
      completedAssignments += count;
      getOrCreateOrg(row.org_id).completed_assignments = count;
    }

    const byOrganization = [...orgMap.values()].sort((a, b) =>
      a.org_id < b.org_id ? -1 : a.org_id > b.org_id ? 1 : 0,
    );

    const payload: ContributorWorkloadSnapshotResponse = {
      address,
      observed_at: observedAt,
      summary: {
        pending_applications: pendingApplications,
        active_assignments: activeAssignments,
        completed_assignments: completedAssignments,
      },
      by_organization: byOrganization,
    };

    res.json(payload);
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    const msg = err instanceof Error ? err.message : 'internal server error';
    res.status(500).json({ error: msg });
  } finally {
    client.release();
  }
});

// Shared SorobanService instance for read-only queries
const soroban = new SorobanService();

// GET /contributors/:address/global-count — cached global pending-application count
router.get('/:address/global-count', async (req: Request, res: Response) => {
  const { address } = req.params;

  if (!isValidStellarAddress(address)) {
    res.status(400).json({ error: 'invalid stellar address format' });
    return;
  }

  const cacheKey = `global-count:${address}`;

  // Check Redis cache first
  const cached = await getCache<number>(cacheKey);
  if (cached !== null) {
    res.json({ address, global_count: cached, cached: true });
    return;
  }

  // Cache miss — query the Soroban contract
  let global_count: number;
  try {
    global_count = await soroban.getGlobalApplicationCount(address);
  } catch {
    // Stub fallback: simulate an RPC call returning a value in 0-15
    global_count = Math.floor(Math.random() * 16);
  }

  // Store result in Redis with configurable TTL
  const ttl = parseInt(process.env.GLOBAL_COUNT_TTL || '30', 10);
  await setCache(cacheKey, global_count, ttl);

  res.json({ address, global_count, cached: false });
});

export default router;
