import express from 'express';
import request from 'supertest';

const mockQuery = jest.fn();
jest.mock('../../src/db', () => ({
  pool: {
    query: (...args: unknown[]) => mockQuery(...args),
  },
}));

import leaderboardRouter, {
  buildLeaderboardQuery,
  sortLeaderboardEntries,
  LeaderboardEntry,
} from '../../src/routes/leaderboard';

function createTestApp() {
  const app = express();
  app.use('/api/v1/leaderboard', leaderboardRouter);
  return app;
}

describe('Deterministic leaderboard ordering (#1494)', () => {
  beforeEach(() => {
    mockQuery.mockReset();
  });

  describe('buildLeaderboardQuery', () => {
    it('includes deterministic contributor and org_id tie-breakers after completed_count DESC', () => {
      const q = buildLeaderboardQuery({ timeframe: 'all', limit: 10 });
      expect(q.text).toContain('ORDER BY completed_count DESC, contributor ASC, org_id ASC');
    });
  });

  describe('sortLeaderboardEntries', () => {
    it('gives higher completion counts priority over lexicographically earlier contributors', () => {
      const rows: LeaderboardEntry[] = [
        { contributor: 'GAAA', org_id: 'org-1', completed_count: '3' },
        { contributor: 'GZZZ', org_id: 'org-1', completed_count: '5' },
        { contributor: 'GMMM', org_id: 'org-1', completed_count: '4' },
      ];

      const sorted = sortLeaderboardEntries(rows);
      expect(sorted.map((r) => r.contributor)).toEqual(['GZZZ', 'GMMM', 'GAAA']);
    });

    it('breaks equal completion counts deterministically by contributor ASC then org_id ASC', () => {
      const rows: LeaderboardEntry[] = [
        { contributor: 'GCCC', org_id: 'org-b', completed_count: '5' },
        { contributor: 'GAAA', org_id: 'org-b', completed_count: '5' },
        { contributor: 'GAAA', org_id: 'org-a', completed_count: '5' },
        { contributor: 'GBBB', org_id: 'org-a', completed_count: '5' },
      ];

      const sorted = sortLeaderboardEntries(rows);
      expect(sorted).toEqual([
        { contributor: 'GAAA', org_id: 'org-a', completed_count: '5' },
        { contributor: 'GAAA', org_id: 'org-b', completed_count: '5' },
        { contributor: 'GBBB', org_id: 'org-a', completed_count: '5' },
        { contributor: 'GCCC', org_id: 'org-b', completed_count: '5' },
      ]);
    });
  });

  describe('GET /api/v1/leaderboard', () => {
    const app = createTestApp();

    it('returns identical ordering across repeated reads even if DB returns tied rows in different order', async () => {
      const tiedSetA: LeaderboardEntry[] = [
        { contributor: 'GCHARLIE', org_id: 'org-1', completed_count: '2' },
        { contributor: 'GALICE', org_id: 'org-1', completed_count: '2' },
        { contributor: 'GBOB', org_id: 'org-1', completed_count: '2' },
      ];
      const tiedSetB: LeaderboardEntry[] = [
        { contributor: 'GBOB', org_id: 'org-1', completed_count: '2' },
        { contributor: 'GCHARLIE', org_id: 'org-1', completed_count: '2' },
        { contributor: 'GALICE', org_id: 'org-1', completed_count: '2' },
      ];

      mockQuery
        .mockResolvedValueOnce({ rows: tiedSetA })
        .mockResolvedValueOnce({ rows: tiedSetB });

      const first = await request(app).get('/api/v1/leaderboard?limit=3');
      const second = await request(app).get('/api/v1/leaderboard?limit=3');

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(first.body.leaderboard).toEqual(second.body.leaderboard);
      expect(first.body.leaderboard.map((r: LeaderboardEntry) => r.contributor)).toEqual([
        'GALICE',
        'GBOB',
        'GCHARLIE',
      ]);
    });
  });
});
