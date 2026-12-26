import express, { Request, Response, NextFunction } from 'express';
import request from 'supertest';

const mockGetOrLoadCached = jest.fn();
jest.mock('../../src/cache', () => ({
  getOrLoadCached: (...args: unknown[]) => mockGetOrLoadCached(...args),
}));

jest.mock('../../src/db', () => ({
  pool: {
    query: jest.fn(),
    connect: jest.fn(),
  },
}));

import issuesRouter, {
  generateIssueDetailETag,
  matchesIfNoneMatch,
  IssueDetailResponse,
} from '../../src/routes/issues';

function makeIssueDetail(overrides: Partial<IssueDetailResponse> = {}): IssueDetailResponse {
  return {
    issue: {
      id: 42,
      org_id: 'stellar_org',
      title: 'Fix conditional reads',
      body: 'Details here',
      labels: 'backend',
      github_url: 'https://github.com/org/repo/issues/42',
      status: 'open',
      created_at: '2026-12-01T00:00:00.000Z',
    },
    applicant_count: 2,
    assigned_to: null,
    events: [],
    ...overrides,
  };
}

function createTestApp(authMiddleware?: (req: Request, res: Response, next: NextFunction) => void) {
  const app = express();
  app.use(express.json());
  if (authMiddleware) {
    app.use('/api/issues', authMiddleware);
  }
  app.use('/api/issues', issuesRouter);
  return app;
}

describe('Conditional reads of issue details (#1496)', () => {
  beforeEach(() => {
    mockGetOrLoadCached.mockReset();
  });

  describe('ETag helpers', () => {
    it('matches exact, weak, comma-separated, and wildcard If-None-Match values', () => {
      const etag = generateIssueDetailETag('{"id":1}');
      expect(matchesIfNoneMatch(etag, etag)).toBe(true);
      expect(matchesIfNoneMatch(`W/${etag}`, etag)).toBe(true);
      expect(matchesIfNoneMatch(`"other", ${etag}`, etag)).toBe(true);
      expect(matchesIfNoneMatch('*', etag)).toBe(true);
      expect(matchesIfNoneMatch('"different"', etag)).toBe(false);
      expect(matchesIfNoneMatch(undefined, etag)).toBe(false);
    });
  });

  describe('GET /api/issues/:org_id/:issue_id', () => {
    it('returns 200 with ETag and private Cache-Control on initial read, then 304 on matching If-None-Match', async () => {
      const detail = makeIssueDetail();
      mockGetOrLoadCached.mockResolvedValue(detail);
      const app = createTestApp();

      const first = await request(app).get('/api/issues/stellar_org/42');
      expect(first.status).toBe(200);
      expect(first.body).toEqual(detail);
      expect(first.headers.etag).toMatch(/^"[a-f0-9]{64}"$/);
      expect(first.headers['cache-control']).toBe('private, no-cache');
      expect(first.headers.vary).toMatch(/Authorization/i);

      const second = await request(app)
        .get('/api/issues/stellar_org/42')
        .set('If-None-Match', first.headers.etag);

      expect(second.status).toBe(304);
      expect(second.text).toBe('');
      expect(second.headers.etag).toBe(first.headers.etag);
    });

    it('changes the ETag and returns 200 when any field is edited', async () => {
      const original = makeIssueDetail();
      const edited = makeIssueDetail({
        issue: { ...original.issue, title: 'Updated issue title' },
      });

      mockGetOrLoadCached
        .mockResolvedValueOnce(original)
        .mockResolvedValueOnce(edited);

      const app = createTestApp();

      const first = await request(app).get('/api/issues/stellar_org/42');
      const second = await request(app)
        .get('/api/issues/stellar_org/42')
        .set('If-None-Match', first.headers.etag);

      expect(second.status).toBe(200);
      expect(second.body.issue.title).toBe('Updated issue title');
      expect(second.headers.etag).not.toBe(first.headers.etag);
    });

    it('reveals no cached content on unauthorized requests even with matching If-None-Match', async () => {
      const detail = makeIssueDetail();
      const validETag = generateIssueDetailETag(JSON.stringify(detail));
      mockGetOrLoadCached.mockResolvedValue(detail);

      const app = createTestApp((req, res, next) => {
        if (req.headers.authorization !== 'Bearer valid-token') {
          res.status(401).json({ error: 'unauthorized' });
          return;
        }
        next();
      });

      const unauth = await request(app)
        .get('/api/issues/stellar_org/42')
        .set('If-None-Match', validETag);

      expect(unauth.status).toBe(401);
      expect(unauth.headers.etag).toBeUndefined();
      expect(mockGetOrLoadCached).not.toHaveBeenCalled();
    });

    it('returns 404 without ETag when issue does not exist even if If-None-Match is *', async () => {
      mockGetOrLoadCached.mockResolvedValue(null);
      const app = createTestApp();

      const res = await request(app)
        .get('/api/issues/stellar_org/999')
        .set('If-None-Match', '*');

      expect(res.status).toBe(404);
      expect(res.headers.etag).toBeUndefined();
    });
  });
});
