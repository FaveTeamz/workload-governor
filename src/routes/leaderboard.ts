import { Router, Request, Response } from 'express';
import { pool } from '../db';

const router = Router();

export type LeaderboardTimeframe = 'week' | 'month' | 'all';

export const VALID_LEADERBOARD_TIMEFRAMES: readonly LeaderboardTimeframe[] = ['week', 'month', 'all'] as const;

const TIMEFRAME_DURATIONS_MS: Record<Exclude<LeaderboardTimeframe, 'all'>, number> = {
  week: 7 * 24 * 60 * 60 * 1000,
  month: 30 * 24 * 60 * 60 * 1000,
};

export interface LeaderboardWindow {
  timeframe: LeaderboardTimeframe;
  /** Inclusive UTC ISO-8601 start timestamp, or null for open-ended "all" timeframe. */
  start: string | null;
  /** Inclusive UTC ISO-8601 end timestamp derived from the single request clock reading. */
  end: string;
}

export class InvalidTimeframeError extends Error {
  public readonly code = 'invalid_timeframe';
  public readonly statusCode = 400;

  constructor(value: unknown) {
    super(`Invalid timeframe "${String(value)}". Expected one of: ${VALID_LEADERBOARD_TIMEFRAMES.join(', ')}`);
    this.name = 'InvalidTimeframeError';
  }
}

export function parseLeaderboardTimeframe(value: unknown): LeaderboardTimeframe {
  if (value === undefined || value === null || value === '') {
    return 'all';
  }
  if (typeof value === 'string' && (VALID_LEADERBOARD_TIMEFRAMES as readonly string[]).includes(value)) {
    return value as LeaderboardTimeframe;
  }
  throw new InvalidTimeframeError(value);
}

export interface LeaderboardQueryOptions {
  timeframe?: unknown;
  limit?: unknown;
  org_id?: unknown;
  /** Optional clock reading for deterministic query bounds and response metadata. */
  now?: Date;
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
export function buildLeaderboardQuery({ timeframe = 'all', limit, org_id, now = new Date() }: LeaderboardQueryOptions): {
  text: string;
  values: unknown[];
  limit: number;
  window: LeaderboardWindow;
} {
  const parsedTimeframe = parseLeaderboardTimeframe(timeframe);
  const limitNum = Math.min(Math.max(parseInt((limit as string) ?? '20', 10) || 20, 1), 100);

  const windowEnd = new Date(now.getTime());
  const windowEndIso = windowEnd.toISOString();
  let windowStartIso: string | null = null;

  const conditions: string[] = [`event_type = 'completed'`];
  const values: unknown[] = [];

  if (org_id) {
    values.push(org_id);
    conditions.push(`org_id = $${values.length}`);
  }

  if (parsedTimeframe !== 'all') {
    const durationMs = TIMEFRAME_DURATIONS_MS[parsedTimeframe];
    windowStartIso = new Date(windowEnd.getTime() - durationMs).toISOString();
    values.push(windowStartIso);
    conditions.push(`timestamp >= $${values.length}`);
  }

  values.push(windowEndIso);
  conditions.push(`timestamp <= $${values.length}`);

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

  return {
    text,
    values,
    limit: limitNum,
    window: {
      timeframe: parsedTimeframe,
      start: windowStartIso,
      end: windowEndIso,
    },
  };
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
 *
 * Response headers (additive):
 *   X-Leaderboard-Timeframe     – resolved timeframe ("week" | "month" | "all")
 *   X-Leaderboard-Window-Start  – UTC ISO-8601 start bound, or "open" for "all"
 *   X-Leaderboard-Window-End    – UTC ISO-8601 end bound
 *
 * Response body:
 *   Preserves `leaderboard`, `timeframe`, `limit` and adds `window` metadata
 *   (`{ timeframe, start, end }`) derived from the same UTC clock reading.
 */
router.get('/', async (req: Request, res: Response) => {
  const { timeframe = 'all', limit, org_id } = req.query;

  let query: ReturnType<typeof buildLeaderboardQuery>;
  try {
    query = buildLeaderboardQuery({ timeframe, limit, org_id, now: new Date() });
  } catch (err) {
    if (err instanceof InvalidTimeframeError) {
      res.status(err.statusCode).json({
        error: err.code,
        message: err.message,
      });
      return;
    }
    throw err;
  }

  try {
    const result = await pool.query<LeaderboardEntry>(query.text, query.values);
    const leaderboard = sortLeaderboardEntries(result.rows);

    res.setHeader('X-Leaderboard-Timeframe', query.window.timeframe);
    res.setHeader('X-Leaderboard-Window-Start', query.window.start ?? 'open');
    res.setHeader('X-Leaderboard-Window-End', query.window.end);

    res.json({
      leaderboard,
      timeframe,
      limit: query.limit,
      window: query.window,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'internal server error';
    res.status(500).json({ error: msg });
  }
});

export default router;
