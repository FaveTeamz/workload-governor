import { pool } from '../db';
import { getIssuesByIds } from './bulkIssueLookup';

jest.mock('../db', () => ({ pool: { query: jest.fn() } }));

describe('getIssuesByIds', () => {
  beforeEach(() => jest.clearAllMocks());

  it('uses one organization-scoped set query and deduplicates query IDs', async () => {
    const rows = [{ id: 12, org_id: 'stellar-org', title: 'Issue', status: 'open', created_at: '2026-01-01' }];
    (pool.query as jest.Mock).mockResolvedValue({ rows });

    await expect(getIssuesByIds('stellar-org', [12, 19, 12])).resolves.toEqual(rows);
    expect(pool.query).toHaveBeenCalledTimes(1);
    expect(pool.query).toHaveBeenCalledWith(expect.stringContaining('org_id = $1 AND id = ANY($2::int[])'), ['stellar-org', [12, 19]]);
  });

  it('does not query when given an empty list', async () => {
    await expect(getIssuesByIds('stellar-org', [])).resolves.toEqual([]);
    expect(pool.query).not.toHaveBeenCalled();
  });
});
