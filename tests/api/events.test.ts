import request from 'supertest';
import { MockPool, resetDb } from './setup';

const mockPool = new MockPool();
jest.mock('../../src/db', () => ({
  pool: mockPool,
  migrate: jest.fn(),
  healthCheck: jest.fn(),
}));

// The API-key middleware consults Redis for anonymous IP rate limiting before
// any /api route runs. Without a mock, ioredis would try to reach a real
// server and leave every supertest request pending until the Jest timeout.
jest.mock('../../src/services/redis', () => ({
  __esModule: true,
  default: {
    incr: jest.fn().mockResolvedValue(1),
    expire: jest.fn().mockResolvedValue(1),
    ttl: jest.fn().mockResolvedValue(60),
    on: jest.fn(),
    quit: jest.fn().mockResolvedValue(undefined),
    disconnect: jest.fn(),
  },
  getCache: jest.fn().mockResolvedValue(null),
  setCache: jest.fn().mockResolvedValue(undefined),
  invalidateCache: jest.fn().mockResolvedValue(undefined),
  getMetrics: jest.fn().mockReturnValue({ hits: 0, misses: 0, sets: 0, invalidations: 0 }),
  closeRedis: jest.fn().mockResolvedValue(undefined),
}));

import { createApp } from '../../src/app';

const app = createApp();

async function insertEvent(eventType: string, ledger: number, orgId: string) {
  return mockPool.query(
    `INSERT INTO contract_events (event_type, ledger_seq, timestamp, org_id, issue_id, contributor, tx_hash) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [eventType, ledger, new Date().toISOString(), orgId, 1, 'GCONT', `tx-${ledger}-${orgId}`],
  );
}

beforeEach(async () => {
  resetDb();
  await insertEvent('applied', 1, 'org-a');
  await insertEvent('assigned', 2, 'org-a');
  await insertEvent('applied', 3, 'org-b');
});

describe('GET /api/events', () => {
  it('returns all events with pagination metadata', async () => {
    const res = await request(app).get('/api/events');
    expect(res.status).toBe(200);
    expect(res.body.events).toHaveLength(3);
    expect(res.body.pagination.total).toBe(3);
  });

  it('uses documented pagination defaults and accepts the maximum limit', async () => {
    const defaults = await request(app).get('/api/events');
    expect(defaults.status).toBe(200);
    expect(defaults.body.pagination.page).toBe(1);
    expect(defaults.body.pagination.limit).toBe(20);

    const maximum = await request(app).get('/api/events?limit=100');
    expect(maximum.status).toBe(200);
    expect(maximum.body.pagination.limit).toBe(100);
  });

  it('rejects malformed, repeated, unsafe, and out-of-range pagination before querying', async () => {
    const querySpy = jest.spyOn(mockPool, 'query');
    const invalidUrls = [
      '/api/events?page=2abc',
      '/api/events?page=1.5',
      '/api/events?limit=0',
      '/api/events?limit=101',
      '/api/events?page=1&page=2',
      '/api/events?limit=10&limit=20',
      '/api/events?page=9007199254740992',
      '/api/events?page=90071992547410&limit=100',
    ];

    for (const url of invalidUrls) {
      querySpy.mockClear();
      const response = await request(app).get(url);
      expect(response.status).toBe(400);
      expect(response.body.error).toBe('invalid_pagination');
      expect(querySpy).not.toHaveBeenCalled();
    }
    querySpy.mockRestore();
  });

  it('filters by org_id', async () => {
    const res = await request(app).get('/api/events?org_id=org-a');
    expect(res.status).toBe(200);
    expect(res.body.events).toHaveLength(2);
  });

  it('filters by event_type', async () => {
    const res = await request(app).get('/api/events?event_type=applied');
    expect(res.status).toBe(200);
    expect(res.body.events).toHaveLength(2);
  });

  it('respects limit', async () => {
    const res = await request(app).get('/api/events?limit=1');
    expect(res.status).toBe(200);
    expect(res.body.events).toHaveLength(1);
    expect(res.body.pagination.has_more).toBe(true);
  });

  it('uses ledger and ID cursors to keep equal-ledger events on exactly one page', async () => {
    await insertEvent('withdrew', 3, 'org-c');
    const first = await request(app).get('/api/events?limit=2');
    expect(first.status).toBe(200);
    expect(first.body.events.map((event: { id: number }) => event.id)).toEqual([4, 3]);
    expect(first.body.pagination.next_cursor).toEqual(expect.any(String));

    const second = await request(app)
      .get('/api/events')
      .query({ limit: 2, cursor: first.body.pagination.next_cursor });
    expect(second.status).toBe(200);
    expect(second.body.events.map((event: { id: number }) => event.id)).toEqual([2, 1]);
    expect(second.body.events.some((event: { id: number }) => event.id === 3)).toBe(false);
  });

  it('does not let newer inserts shift the next cursor page', async () => {
    const first = await request(app).get('/api/events?limit=1');
    expect(first.body.events[0].id).toBe(3);
    await insertEvent('completed', 4, 'org-new');

    const second = await request(app)
      .get('/api/events')
      .query({ limit: 1, cursor: first.body.pagination.next_cursor });
    expect(second.status).toBe(200);
    expect(second.body.events[0].id).toBe(2);
  });

  it('rejects cursor/page combinations and cursors bound to different filters', async () => {
    const first = await request(app).get('/api/events?org_id=org-a&limit=1');
    const cursor = first.body.pagination.next_cursor;
    const withPage = await request(app)
      .get('/api/events')
      .query({ page: 2, limit: 1, cursor });
    expect(withPage.status).toBe(400);

    const wrongFilter = await request(app)
      .get('/api/events')
      .query({ org_id: 'org-b', limit: 1, cursor });
    expect(wrongFilter.status).toBe(400);
  });
});

describe('GET /api/events/counts/by-ledger', () => {
  it('includes boundary events and zero-count intervals in bounded buckets', async () => {
    await insertEvent('assigned', 4, 'org-a');
    await insertEvent('completed', 10, 'org-b');
    const response = await request(app).get(
      '/api/events/counts/by-ledger?start_ledger=1&end_ledger=10&bucket_width=3',
    );

    expect(response.status).toBe(200);
    expect(response.body.buckets).toEqual([
      { start_ledger: 1, end_ledger: 3, event_count: 3 },
      { start_ledger: 4, end_ledger: 6, event_count: 1 },
      { start_ledger: 7, end_ledger: 9, event_count: 0 },
      { start_ledger: 10, end_ledger: 10, event_count: 1 },
    ]);
  });

  it('rejects invalid and excessive ranges before querying the database', async () => {
    const querySpy = jest.spyOn(mockPool, 'query');
    querySpy.mockClear();
    const invalid = await request(app).get(
      '/api/events/counts/by-ledger?start_ledger=10&end_ledger=1&bucket_width=1',
    );
    expect(invalid.status).toBe(400);
    expect(querySpy).not.toHaveBeenCalled();

    const excessive = await request(app).get(
      '/api/events/counts/by-ledger?start_ledger=1&end_ledger=1001&bucket_width=1',
    );
    expect(excessive.status).toBe(400);
    expect(excessive.body.error).toBe('too_many_buckets');
    expect(querySpy).not.toHaveBeenCalled();
    querySpy.mockRestore();
  });
});
