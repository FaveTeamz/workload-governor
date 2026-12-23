import { getOrLoadCached } from '../../src/cache';
import { getCache, setCache } from '../../src/services/redis';

jest.mock('../../src/services/redis', () => ({
  getCache: jest.fn(),
  setCache: jest.fn().mockResolvedValue(undefined),
}));

describe('getOrLoadCached', () => {
  beforeEach(() => jest.clearAllMocks());

  it('shares one loader for concurrent reads of the same scoped key', async () => {
    (getCache as jest.Mock).mockResolvedValue(null);
    let resolve!: (value: { id: string }) => void;
    const loader = jest.fn(() => new Promise<{ id: string }>((done) => { resolve = done; }));

    const first = getOrLoadCached('org:alpha:issue:7', loader, 45);
    const second = getOrLoadCached('org:alpha:issue:7', loader, 45);
    await Promise.resolve();
    resolve({ id: '7' });

    await expect(Promise.all([first, second])).resolves.toEqual([{ id: '7' }, { id: '7' }]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(setCache).toHaveBeenCalledWith('org:alpha:issue:7', { id: '7' }, 45);
  });

  it('removes rejected loads so the next request can retry', async () => {
    (getCache as jest.Mock).mockResolvedValue(null);
    const loader = jest.fn()
      .mockRejectedValueOnce(new Error('temporary read failure'))
      .mockResolvedValueOnce({ value: 2 });

    await expect(getOrLoadCached('org:alpha:issue:7', loader)).rejects.toThrow('temporary read failure');
    await expect(getOrLoadCached('org:alpha:issue:7', loader)).resolves.toEqual({ value: 2 });
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it('does not share loaders across different organization scopes', async () => {
    (getCache as jest.Mock).mockResolvedValue(null);
    const loader = jest.fn(async (value: string) => value);

    await expect(Promise.all([
      getOrLoadCached('org:alpha:issue:7', () => loader('alpha')),
      getOrLoadCached('org:beta:issue:7', () => loader('beta')),
    ])).resolves.toEqual(['alpha', 'beta']);
    expect(loader).toHaveBeenCalledTimes(2);
  });
});
