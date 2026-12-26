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
  InvalidTimeframeError,
  parseLeaderboardTimeframe,
} from '../../src/routes/leaderboard';

function createTestApp() {
  const app = express();
  app.use('/api/v1/leaderboard', leaderboardRouter);
  return app;
}

describe('Leaderboard calculation windows (#1495)', () => {
  beforeEach(() => {
    mockQuery.mockReset();
    mockQuery.mockResolvedValue({ rows: [] });
  });

  describe('buildLeaderboardQuery', () => {
    const fixedNow = new Date('2026-12-26T12:00:00.000Z');

    it('derives matching UTC bounds for week timeframe from one clock reading', () => {
      const q = buildLeaderboardQuery({ timeframe: 'week', limit: 10, now: fixedNow });

      expect(q.window).toEqual({
        timeframe: 'week',
        start: '2026-12-19T12:00:00.000Z',
        end: '2026-12-26T12:00:00.000Z',
      });
      expect(q.values).toEqual(['2026-12-19T12:00:00.000Z', '2026-12-26T12:00:00.000Z', 10]);
      expect(q.text).toContain('timestamp >= $1');
      expect(q.text).toContain('timestamp <= $2');
    });

    it('derives matching UTC bounds for month timeframe from one clock reading', () => {
      const q = buildLeaderboardQuery({ timeframe: 'month', limit: 25, now: fixedNow });

      expect(q.window).toEqual({
        timeframe: 'month',
        start: '2026-11-26T12:00:00.000Z',
        end: '2026-12-26T12:00:00.000Z',
      });
      expect(q.values).toEqual(['2026-11-26T12:00:00.000Z', '2026-12-26T12:00:00.000Z', 25]);
    });

    it('reports an open start (null) for all-time timeframe', () => {
      const q = buildLeaderboardQuery({ timeframe: 'all', now: fixedNow });

      expect(q.window).toEqual({
        timeframe: 'all',
        start: null,
        end: '2026-12-26T12:00:00.000Z',
      });
      expect(q.values).toEqual(['2026-12-26T12:00:00.000Z', 20]);
      expect(q.text).not.toContain('timestamp >=');
      expect(q.text).toContain('timestamp <= $1');
    });

    it('throws InvalidTimeframeError for unsupported timeframe values', () => {
      expect(() => parseLeaderboardTimeframe('year')).toThrow(InvalidTimeframeError);
      expect(() => buildLeaderboardQuery({ timeframe: 'quarter', now: fixedNow })).toThrow(InvalidTimeframeError);
    });
  });

  describe('GET /api/v1/leaderboard', () => {
    const app = createTestApp();

    it('exposes additive window metadata and headers for week timeframe', async () => {
      const res = await request(app).get('/api/v1/leaderboard?timeframe=week&limit=5');

      expect(res.status).toBe(200);
      expect(res.body.leaderboard).toEqual([]);
      expect(res.body.timeframe).toBe('week');
      expect(res.body.limit).toBe(5);
      expect(res.body.window.timeframe).toBe('week');
      expect(typeof res.body.window.start).toBe('string');
      expect(typeof res.body.window.end).toBe('string');

      const diffMs = Date.parse(res.body.window.end) - Date.parse(res.body.window.start);
      expect(diffMs).toBe(7 * 24 * 60 * 60 * 1000);

      expect(res.headers['x-leaderboard-timeframe']).toBe('week');
      expect(res.headers['x-leaderboard-window-start']).toBe(res.body.window.start);
      expect(res.headers['x-leaderboard-window-end']).toBe(res.body.window.end);
    });

    it('reports open start in body and header for all-time queries', async () => {
      const res = await request(app).get('/api/v1/leaderboard?timeframe=all');

      expect(res.status).toBe(200);
      expect(res.body.window.start).toBeNull();
      expect(typeof res.body.window.end).toBe('string');
      expect(res.headers['x-leaderboard-window-start']).toBe('open');
      expect(res.headers['x-leaderboard-window-end']).toBe(res.body.window.end);
    });

    it('returns 400 with documented error contract for invalid timeframe', async () => {
      const res = await request(app).get('/api/v1/leaderboard?timeframe=decade');

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: 'invalid_timeframe',
        message: expect.stringMatching(/week, month, all/),
      });
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });
});
