import { createHash } from 'crypto';
import { Router, Request, Response } from 'express';
import { pool } from '../db';
import { getOrLoadCached } from '../cache';
import { validateQuery, validateBody, validateOrgIdParam } from '../middleware/validation';
import { issueQuerySchema, bulkRegisterIssuesSchema, BulkRegisterIssuesInput, bulkIssueLookupSchema, BulkIssueLookupInput } from '../schemas/issues';
import { getIssuesByIds } from '../services/bulkIssueLookup';

const router = Router();

router.param('org_id', validateOrgIdParam);

interface IssuesListParams {
  org_id?: string;
  status?: string;
  search?: string;
  page?: string;
  limit?: string;
}

interface IssueRow {
  id: number;
  org_id: string;
  title: string;
  status: string;
  created_at: string;
}

interface IssuesResponse {
  issues: IssueRow[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

router.get(
  '/',
  validateQuery(issueQuerySchema),
  async (req: Request, res: Response) => {
    try {
      const { org_id, status, search, page = '1', limit = '10' } = req.query as IssuesListParams;

    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.min(100, Math.max(1, parseInt(limit as string, 10) || 10));

    const conditions: string[] = [];
    const params: unknown[] = [];

    if (org_id) {
      params.push(org_id);
      conditions.push(`org_id = $${params.length}`);
    }
    if (status) {
      params.push(status);
      conditions.push(`status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      conditions.push(`title ILIKE $${params.length}`);
    }

    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

    const countResult = await pool.query<{ count: string }>(
      `SELECT COUNT(*) as count FROM issues ${where}`,
      params,
    );
    const total = parseInt((countResult.rows[0]?.count as string) || '0', 10);

    const offset = (pageNum - 1) * limitNum;
    params.push(limitNum);
    params.push(offset);

    const { rows } = await pool.query<IssueRow>(
      `SELECT * FROM issues ${where} ORDER BY id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );

    const response: IssuesResponse = {
      issues: rows,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.ceil(total / limitNum),
    };

    res.json(response);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'internal server error';
    res.status(500).json({ error: msg });
    }
  }
);

// ---------------------------------------------------------------------------
// GET /api/issues/:org_id/:issue_id
// Returns full issue detail: DB metadata, applicant count, assigned
// contributor (if any), and the event timeline for this issue.
// ---------------------------------------------------------------------------

export interface IssueDetailRow {
  id: number;
  org_id: string;
  title: string;
  /** Markdown body synced from GitHub. May be null for legacy rows. */
  body: string | null;
  /** Comma-separated label names. May be null. */
  labels: string | null;
  /** URL of the issue on GitHub. */
  github_url: string | null;
  status: string;
  created_at: string;
}

export interface IssueDetailEvent {
  id: number;
  event_type: string;
  contributor: string | null;
  actor: string;
  timestamp: string;
  tx_hash: string | null;
}

export interface IssueDetailResponse {
  issue: IssueDetailRow;
  applicant_count: number;
  /** Contributor address if the issue is currently assigned, otherwise null. */
  assigned_to: string | null;
  events: IssueDetailEvent[];
}

const CACHE_TTL_SECONDS = 30;

/**
 * Generates a strong ETag validator from a serialized JSON representation.
 */
export function generateIssueDetailETag(serializedBody: string): string {
  const digest = createHash('sha256').update(serializedBody, 'utf8').digest('hex');
  return `"${digest}"`;
}

/**
 * Evaluates an HTTP If-None-Match header against the current strong ETag
 * using weak comparison per RFC 9110 §13.1.2.
 */
export function matchesIfNoneMatch(ifNoneMatchHeader: string | undefined, currentETag: string): boolean {
  if (!ifNoneMatchHeader) {
    return false;
  }
  const trimmed = ifNoneMatchHeader.trim();
  if (trimmed === '*') {
    return true;
  }
  const normalize = (tag: string): string => tag.trim().replace(/^W\//i, '');
  const currentNormalized = normalize(currentETag);
  return trimmed
    .split(',')
    .some((candidate) => normalize(candidate) === currentNormalized);
}

// POST /api/issues/:org_id/bulk-lookup
// Duplicates are preserved in the response order; missing IDs have issue:null.
router.post('/:org_id/bulk-lookup', validateBody(bulkIssueLookupSchema), async (req: Request, res: Response) => {
  const { org_id } = req.params;
  const { issue_ids } = req.body as BulkIssueLookupInput;
  try {
    const issues = await getIssuesByIds(org_id, issue_ids);
    const byId = new Map(issues.map((issue) => [issue.id, issue]));
    return res.json({
      org_id,
      results: issue_ids.map((id) => ({ id, issue: byId.get(id) ?? null })),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'internal server error';
    return res.status(500).json({ error: msg });
  }
});

router.get('/:org_id/:issue_id', async (req: Request, res: Response) => {
  const { org_id, issue_id } = req.params;

  // Basic validation
  const issueIdNum = parseInt(issue_id, 10);
  if (!org_id || isNaN(issueIdNum) || issueIdNum < 1) {
    return res.status(400).json({ error: 'Invalid org_id or issue_id' });
  }

  const cacheKey = `issue_detail:${org_id}:${issueIdNum}`;

  try {
    const response = await getOrLoadCached<IssueDetailResponse | null>(cacheKey, async () => {
    // 1. Fetch the issue row
    const issueResult = await pool.query<IssueDetailRow>(
      `SELECT id, org_id, title, body, labels, github_url, status, created_at
       FROM issues
       WHERE org_id = $1 AND id = $2
       LIMIT 1`,
      [org_id, issueIdNum],
    );

    if (issueResult.rows.length === 0) {
      return null;
    }

    const issue = issueResult.rows[0];

    // 2. Applicant count (pending applications only)
    const appCountResult = await pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count
       FROM applications
       WHERE org_id = $1 AND issue_id = $2 AND deleted_at IS NULL`,
      [org_id, issueIdNum],
    );
    const applicant_count = parseInt(appCountResult.rows[0]?.count ?? '0', 10);

    // 3. Current assignment (if any)
    const assignResult = await pool.query<{ contributor: string }>(
      `SELECT contributor
       FROM assignments
       WHERE org_id = $1 AND issue_id = $2
       LIMIT 1`,
      [org_id, issueIdNum],
    );
    const assigned_to = assignResult.rows[0]?.contributor ?? null;

    // 4. Timeline events for this issue, ordered oldest → newest
    const eventsResult = await pool.query<IssueDetailEvent>(
      `SELECT id, event_type, contributor, actor, timestamp,
              data->>'tx_hash' AS tx_hash
       FROM contract_events
       WHERE org_id = $1 AND issue_id = $2
       ORDER BY timestamp ASC`,
      [org_id, issueIdNum],
    );

    const response: IssueDetailResponse = {
      issue,
      applicant_count,
      assigned_to,
      events: eventsResult.rows,
    };

    return response;
    }, CACHE_TTL_SECONDS);
    if (!response) return res.status(404).json({ error: 'Issue not found' });

    const serializedBody = JSON.stringify(response);
    const etag = generateIssueDetailETag(serializedBody);

    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    res.vary('Authorization');
    res.vary('X-API-Key');

    const ifNoneMatch = req.headers['if-none-match'];
    const ifNoneMatchValue = Array.isArray(ifNoneMatch) ? ifNoneMatch.join(', ') : ifNoneMatch;
    if (matchesIfNoneMatch(ifNoneMatchValue, etag)) {
      return res.status(304).end();
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).send(serializedBody);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'internal server error';
    return res.status(500).json({ error: msg });
  }
});

// ---------------------------------------------------------------------------
// POST /api/orgs/:orgId/issues/bulk — bulk register issues
// Accepts an array of issue IDs, processes them in a transaction
// Returns a report of succeeded/failed registrations
// ---------------------------------------------------------------------------

interface BulkRegistrationReport {
  succeeded: number[];
  failed: Array<{
    issueId: number;
    error: string;
  }>;
  total: number;
  timestamp: string;
}

router.post(
  '/:org_id/issues/bulk',
  validateBody(bulkRegisterIssuesSchema),
  async (req: Request, res: Response) => {
    const { org_id } = req.params;
    const { issue_ids } = req.body as BulkRegisterIssuesInput;

    const client = await pool.connect();
    try {
      await client.query('BEGIN TRANSACTION ISOLATION LEVEL SERIALIZABLE');

      const succeeded: number[] = [];
      const failed: Array<{ issueId: number; error: string }> = [];

      for (const issueId of issue_ids) {
        try {
          // Check if issue already exists
          const existingIssue = await client.query(
            'SELECT id FROM issues WHERE org_id = $1 AND id = $2 LIMIT 1',
            [org_id, issueId]
          );

          if (existingIssue.rows.length > 0) {
            failed.push({
              issueId,
              error: 'Issue already registered',
            });
            continue;
          }

          // Register the issue
          await client.query(
            `INSERT INTO issues (org_id, id, title, status, created_at)
             VALUES ($1, $2, $3, $4, NOW())`,
            [org_id, issueId, `Issue #${issueId}`, 'open']
          );

          succeeded.push(issueId);
        } catch (err) {
          const errorMsg = err instanceof Error ? err.message : 'Unknown error';
          failed.push({
            issueId,
            error: errorMsg,
          });
        }
      }

      // If any failures occurred, rollback everything
      if (failed.length > 0) {
        await client.query('ROLLBACK');
        return res.status(409).json({
          error: 'Partial failure during bulk registration',
          succeeded,
          failed,
          total: issue_ids.length,
          timestamp: new Date().toISOString(),
        });
      }

      // All succeeded, commit
      await client.query('COMMIT');

      const report: BulkRegistrationReport = {
        succeeded,
        failed,
        total: issue_ids.length,
        timestamp: new Date().toISOString(),
      };

      res.status(201).json(report);
    } catch (err) {
      await client.query('ROLLBACK');
      const msg = err instanceof Error ? err.message : 'internal server error';
      res.status(500).json({ error: msg });
    } finally {
      client.release();
    }
  }
);

export default router;
