import { pool } from '../db';

export interface BulkIssueLookupRow {
  id: number;
  org_id: string;
  title: string;
  status: string;
  created_at: string;
}

/** Resolve a set of issue IDs in one organization-scoped database query. */
export async function getIssuesByIds(orgId: string, issueIds: number[]): Promise<BulkIssueLookupRow[]> {
  if (issueIds.length === 0) return [];
  const { rows } = await pool.query<BulkIssueLookupRow>(
    `SELECT id, org_id, title, status, created_at
       FROM issues
      WHERE org_id = $1 AND id = ANY($2::int[])`,
    [orgId, [...new Set(issueIds)]],
  );
  return rows;
}
