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
