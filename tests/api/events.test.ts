import request from 'supertest';
import { MockPool, resetDb } from './setup';

const mockPool = new MockPool();
jest.mock('../../src/db', () => ({
  pool: mockPool,
  migrate: jest.fn(),
  healthCheck: jest.fn(),
}));

import { createApp } from '../../src/app';

const app = createApp();

async function insertEvent(eventType: string, ledger: number, orgId: string) {
  return mockPool.query(
    `INSERT INTO contract_events (event_type, ledger_seq, timestamp, actor, org_id, issue_id, contributor, data) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [eventType, ledger, new Date().toISOString(), 'GACTOR', orgId, 1, 'GCONT', '{}'],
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
    expect(res.body.pagination.hasMore).toBe(true);
  });
});
