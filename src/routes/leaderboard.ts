import { Router, Request, Response } from 'express';
import { pool } from '../db';

const router = Router();

export interface LeaderboardQueryOptions {
  timeframe?: unknown;
  limit?: unknown;
  org_id?: unknown;
}

export interface LeaderboardEntry {
  contributor: string;
  org_id: string;
  completed_count: string | number;
}

/**
 * Deterministic comparator and sorter for leaderboard entries.
 *
 * Tie-breaking order (matches SQL `ORDER BY`):
 *   1. `completed_count` DESC (higher completion counts always retain priority)
 *   2. `contributor` ASC (lexicographical code-point order on contributor identity)
 *   3. `org_id` ASC (lexicographical code-point order when the same contributor
 *      appears across multiple organizations)
 */
export function sortLeaderboardEntries<T extends LeaderboardEntry>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => {
    const countDiff = Number(b.completed_count) - Number(a.completed_count);
    if (countDiff !== 0) {
      return countDiff;
    }
    if (a.contributor !== b.contributor) {
      return a.contributor < b.contributor ? -1 : 1;
    }
    if (a.org_id !== b.org_id) {
      return a.org_id < b.org_id ? -1 : 1;
    }
    return 0;
  });
}

/**
 * Builds the leaderboard aggregation (contributors ranked by completed
 * assignments). Exported so the EXPLAIN ANALYZE benchmark in
 * tests/perf/leaderboardQuery.test.ts measures exactly the SQL the endpoint runs.
 *
 * Only `completed` events are counted. The filter is always part of the WHERE
 * clause, so the query is valid with or without an org/timeframe filter, and
 * it can use the partial index `idx_contract_events_completed_contributor`.
 *
 * Ordering & tie display:
 * Results are ordered by `completed_count DESC, contributor ASC, org_id ASC`.
 * Contributors with equal completion counts are displayed in ascending
 * lexicographical order of their contributor identity (and `org_id` if tied
 * across orgs), ensuring stable placement across repeated reads and at the
 * `LIMIT` cutoff.
 */
export function buildLeaderboardQuery({ timeframe = 'all', limit, org_id }: LeaderboardQueryOptions): {
  text: string;
  values: unknown[];
  limit: number;
} {
  const limitNum = Math.min(Math.max(parseInt((limit as string) ?? '20', 10) || 20, 1), 100);

  const conditions: string[] = [`event_type = 'completed'`];
  const values: unknown[] = [];

  if (org_id) {
    values.push(org_id);
    conditions.push(`org_id = $${values.length}`);
  }

  if (timeframe === 'week') {
    conditions.push(`timestamp >= NOW() - INTERVAL '7 days'`);
  } else if (timeframe === 'month') {
    conditions.push(`timestamp >= NOW() - INTERVAL '30 days'`);
  }

  values.push(limitNum);
  const text = `SELECT
       contributor,
       org_id,
       COUNT(*) AS completed_count
     FROM contract_events
     WHERE ${conditions.join(' AND ')}
     GROUP BY contributor, org_id
     ORDER BY completed_count DESC, contributor ASC, org_id ASC
     LIMIT $${values.length}`;

  return { text, values, limit: limitNum };
}

/**
 * GET /api/v1/leaderboard
 *
 * Returns contributors ranked by completed assignments.
 * Ties in `completed_count` are broken deterministically by `contributor ASC`,
 * then `org_id ASC`, so repeated reads and entries at the `limit` cutoff
 * remain reproducible.
 *
 * Query params:
 *   timeframe  – "week" | "month" | "all" (default "all")
 *   limit      – max results (1-100, default 20)
 *   org_id     – optional filter by org
 */
router.get('/', async (req: Request, res: Response) => {
  const { timeframe = 'all', limit, org_id } = req.query;
  const query = buildLeaderboardQuery({ timeframe, limit, org_id });

  try {
    const result = await pool.query<LeaderboardEntry>(query.text, query.values);
    const leaderboard = sortLeaderboardEntries(result.rows);

    res.json({
      leaderboard,
      timeframe,
      limit: query.limit,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'internal server error';
    res.status(500).json({ error: msg });
  }
});

export default router;
