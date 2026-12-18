const mockQuery = jest.fn();
jest.mock('../../src/db', () => ({
  pool: { query: mockQuery },
  getCheckpoint: jest.fn(),
  saveCheckpoint: jest.fn(),
}));
jest.mock('../../src/services/redis', () => ({
  getCache: jest.fn().mockResolvedValue(null),
  setCache: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../src/services/event-bus', () => ({ publishLiveEvent: jest.fn() }));
jest.mock('../../src/metrics', () => ({
  indexerLastProcessedLedger: { set: jest.fn() },
  indexerLedgerLag: { set: jest.fn() },
  indexerEventsProcessed: { inc: jest.fn() },
}));

import { getIndexerGapReport } from '../../src/eventIndexer';

describe('getIndexerGapReport', () => {
  it('merges adjacent completed scans and reports gaps independently of event density', async () => {
    mockQuery.mockResolvedValueOnce({ rows: [
      { start_ledger: '100', end_ledger: '120' },
      { start_ledger: '121', end_ledger: '140' },
      { start_ledger: '150', end_ledger: '160' },
    ] });

    await expect(getIndexerGapReport(110, 155)).resolves.toEqual({
      from_ledger: 110,
      to_ledger: 155,
      covered_ranges: [
        { from_ledger: 110, to_ledger: 140 },
        { from_ledger: 150, to_ledger: 155 },
      ],
      missing_ranges: [{ from_ledger: 141, to_ledger: 149 }],
    });
  });
});
