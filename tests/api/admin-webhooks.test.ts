import request from 'supertest';
import { MockPool, resetDb, tbl } from './setup';

const mockPool = new MockPool();
jest.mock('../../src/db', () => ({
  pool: mockPool,
  migrate: jest.fn(),
  healthCheck: jest.fn(),
}));

jest.mock('../../src/services/redis', () => ({
  invalidateCache: jest.fn().mockResolvedValue(undefined),
  getCached: jest.fn().mockResolvedValue(null),
  setCached: jest.fn().mockResolvedValue(undefined),
  lrange: jest.fn().mockResolvedValue([]),
}));

jest.mock('../../src/services/webhook-dispatcher', () => ({
  DLQ_KEY: 'dlq:webhooks',
  dispatchAssignmentEvent: jest.fn().mockResolvedValue(undefined),
  dispatchToWebhook: jest.fn(),
}));

import { createApp } from '../../src/app';
import { logger } from '../../src/logger';
import { dispatchToWebhook } from '../../src/services/webhook-dispatcher';

const app = createApp();
const dispatchMock = dispatchToWebhook as jest.MockedFunction<typeof dispatchToWebhook>;
const adminToken = 'test-admin-token';

function seedDeadLetter(id: number, createdAt: string): void {
  tbl('webhook_dead_letters').push({
    id,
    webhook_id: 7,
    payload: {
      event: 'assignment.created',
      org_id: 'stellar',
      issue_id: id,
      contributor: 'GCONTRIBUTOR',
      ledger: 42,
      timestamp: createdAt,
    },
    last_error: 'delivery failed',
    attempts: 5,
    last_status_code: 503,
    last_response_body: null,
    created_at: createdAt,
    url: 'https://hooks.example.test/events',
    secret: 'webhook-secret',
  });
}

beforeEach(() => {
  resetDb();
  process.env.ADMIN_TOKEN = adminToken;
  dispatchMock.mockReset();
  dispatchMock.mockResolvedValue(true);
});

describe('GET /api/admin/webhooks/dlq', () => {
  it('uses a stable created_at/id cursor and excludes concurrent newer rows from later pages', async () => {
    const createdAt = '2026-12-18T10:00:00.000Z';
    seedDeadLetter(1, createdAt);
    seedDeadLetter(2, createdAt);
    seedDeadLetter(3, createdAt);

    const firstPage = await request(app)
      .get('/api/admin/webhooks/dlq?limit=2')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(firstPage.status).toBe(200);
    expect(firstPage.body.entries.map((entry: { id: number }) => entry.id)).toEqual([3, 2]);
    expect(firstPage.body.nextCursor).toEqual(expect.any(String));
    expect(firstPage.body.entries[0]).not.toHaveProperty('secret');

    seedDeadLetter(4, createdAt);
    const lastPage = await request(app)
      .get(`/api/admin/webhooks/dlq?limit=2&cursor=${encodeURIComponent(firstPage.body.nextCursor)}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(lastPage.status).toBe(200);
    expect(lastPage.body.entries.map((entry: { id: number }) => entry.id)).toEqual([1]);
    expect(lastPage.body.nextCursor).toBeNull();
  });

  it('rejects malformed cursors and out-of-range page sizes', async () => {
    const malformedCursor = await request(app)
      .get('/api/admin/webhooks/dlq?cursor=not-a-cursor!')
      .set('Authorization', `Bearer ${adminToken}`);
    const invalidLimit = await request(app)
      .get('/api/admin/webhooks/dlq?limit=101')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(malformedCursor.status).toBe(400);
    expect(invalidLimit.status).toBe(400);
  });
});

describe('POST /api/admin/webhooks/dlq/:id/replay', () => {
  it('does not dispatch denied requests', async () => {
    const response = await request(app).post('/api/admin/webhooks/dlq/1/replay');

    expect(response.status).toBe(401);
    expect(dispatchMock).not.toHaveBeenCalled();
  });

  it('audits accepted requests and final outcomes without logging the bearer token', async () => {
    seedDeadLetter(1, '2026-12-18T10:00:00.000Z');
    const infoSpy = jest.spyOn(logger, 'info');

    try {
      const response = await request(app)
        .post('/api/admin/webhooks/dlq/1/replay')
        .set('Authorization', `Bearer ${adminToken}`);

      expect(response.status).toBe(200);
      const auditEvents = infoSpy.mock.calls
        .map(([fields]): unknown => fields)
        .filter((fields) =>
          typeof fields === 'object' &&
          fields !== null &&
          'audit' in fields &&
          fields.audit === true,
        );
      expect(auditEvents).toEqual(expect.arrayContaining([
        expect.objectContaining({
          action: 'webhook_replay',
          target: { type: 'webhook', id: '1' },
          outcome: 'success',
          details: { stage: 'accepted' },
        }),
        expect.objectContaining({
          action: 'webhook_replay',
          target: { type: 'webhook', id: '1' },
          outcome: 'success',
          details: { stage: 'completed' },
        }),
      ]));
      expect(JSON.stringify(auditEvents)).not.toContain(adminToken);
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('records a failed final outcome when delivery fails', async () => {
    seedDeadLetter(1, '2026-12-18T10:00:00.000Z');
    dispatchMock.mockResolvedValue(false);
    const infoSpy = jest.spyOn(logger, 'info');

    try {
      const response = await request(app)
        .post('/api/admin/webhooks/dlq/1/replay')
        .set('Authorization', `Bearer ${adminToken}`);
      const auditEvents = infoSpy.mock.calls
        .map(([fields]): unknown => fields)
        .filter((fields) =>
          typeof fields === 'object' &&
          fields !== null &&
          'audit' in fields &&
          fields.audit === true,
        );

      expect(response.status).toBe(502);
      expect(auditEvents).toEqual(expect.arrayContaining([
        expect.objectContaining({
          action: 'webhook_replay',
          target: { type: 'webhook', id: '1' },
          outcome: 'failure',
          details: { stage: 'completed' },
        }),
      ]));
    } finally {
      infoSpy.mockRestore();
    }
  });
});
