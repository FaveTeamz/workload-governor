import express from 'express';
import request from 'supertest';

const mockClientQuery = jest.fn();
const mockClientRelease = jest.fn();
const mockPoolConnect = jest.fn();

jest.mock('../../src/db', () => ({
  pool: {
    query: jest.fn(),
    connect: (...args: unknown[]) => mockPoolConnect(...args),
  },
}));

jest.mock('../../src/services/redis', () => ({
  getCache: jest.fn().mockResolvedValue(null),
  setCache: jest.fn().mockResolvedValue(undefined),
}));

jest.mock('../../src/soroban', () => ({
  SorobanService: jest.fn().mockImplementation(() => ({
    getGlobalApplicationCount: jest.fn().mockResolvedValue(0),
  })),
}));

import contributorsRouter from '../../src/routes/contributors';

const VALID_ADDRESS = 'G' + 'A'.repeat(55);

function createTestApp() {
  const app = express();
  app.use('/api/v1/contributors', contributorsRouter);
  return app;
}

describe('Consistent contributor workload snapshot (#1498)', () => {
  beforeEach(() => {
    mockClientQuery.mockReset();
    mockClientRelease.mockReset();
    mockPoolConnect.mockReset();
    mockPoolConnect.mockResolvedValue({
      query: mockClientQuery,
      release: mockClientRelease,
    });
  });

  it('reads summary counts and active assignment totals inside a REPEATABLE READ READ ONLY snapshot', async () => {
    const observedAt = '2026-12-26T08:00:00.000Z';
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockResolvedValueOnce({ rows: [{ observed_at: observedAt }] }) // NOW()
      .mockResolvedValueOnce({ rows: [{ org_id: 'org_b', cnt: '2' }, { org_id: 'org_a', cnt: '1' }] }) // applications
      .mockResolvedValueOnce({ rows: [{ org_id: 'org_a', cnt: '1' }] }) // assignments
      .mockResolvedValueOnce({ rows: [{ org_id: 'org_b', cnt: '4' }] }) // completed
      .mockResolvedValueOnce({ rows: [] }); // COMMIT

    const app = createTestApp();
    const res = await request(app).get(`/api/v1/contributors/${VALID_ADDRESS}/workload-snapshot`);

    expect(res.status).toBe(200);
    expect(mockClientQuery.mock.calls[0][0]).toBe(
      'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY',
    );
    expect(mockClientQuery.mock.calls[mockClientQuery.mock.calls.length - 1][0]).toBe('COMMIT');
    expect(mockClientRelease).toHaveBeenCalledTimes(1);

    expect(res.body).toEqual({
      address: VALID_ADDRESS,
      observed_at: observedAt,
      summary: {
        pending_applications: 3,
        active_assignments: 1,
        completed_assignments: 4,
      },
      by_organization: [
        {
          org_id: 'org_a',
          pending_applications: 1,
          active_assignments: 1,
          completed_assignments: 0,
        },
        {
          org_id: 'org_b',
          pending_applications: 2,
          active_assignments: 0,
          completed_assignments: 4,
        },
      ],
    });
  });

  it('returns documented zero values for an empty contributor', async () => {
    const observedAt = '2026-12-26T08:05:00.000Z';
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockResolvedValueOnce({ rows: [{ observed_at: observedAt }] }) // NOW()
      .mockResolvedValueOnce({ rows: [] }) // applications
      .mockResolvedValueOnce({ rows: [] }) // assignments
      .mockResolvedValueOnce({ rows: [] }) // completed
      .mockResolvedValueOnce({ rows: [] }); // COMMIT

    const app = createTestApp();
    const res = await request(app).get(`/api/v1/contributors/${VALID_ADDRESS}/workload-snapshot`);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      address: VALID_ADDRESS,
      observed_at: observedAt,
      summary: {
        pending_applications: 0,
        active_assignments: 0,
        completed_assignments: 0,
      },
      by_organization: [],
    });
  });

  it('returns 400 for invalid Stellar address without opening a transaction', async () => {
    const app = createTestApp();
    const res = await request(app).get('/api/v1/contributors/invalid-addr/workload-snapshot');

    expect(res.status).toBe(400);
    expect(mockPoolConnect).not.toHaveBeenCalled();
  });

  it('rolls back and releases the client when a query fails', async () => {
    mockClientQuery
      .mockResolvedValueOnce({ rows: [] }) // BEGIN
      .mockRejectedValueOnce(new Error('db snapshot error')) // NOW()
      .mockResolvedValueOnce({ rows: [] }); // ROLLBACK

    const app = createTestApp();
    const res = await request(app).get(`/api/v1/contributors/${VALID_ADDRESS}/workload-snapshot`);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'db snapshot error' });
    expect(mockClientQuery).toHaveBeenCalledWith('ROLLBACK');
    expect(mockClientRelease).toHaveBeenCalledTimes(1);
  });
});
