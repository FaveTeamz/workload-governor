// Re-export cache helpers from the Redis service for backwards compatibility.
export { getCache as getCached, setCache as setCached, invalidateCache } from './services/redis';
import { getCache, setCache } from './services/redis';

/**
 * Coalesce concurrent cache misses for an identical, fully scoped key.
 * The loader is removed from the in-flight map on both success and failure so
 * rejected loads can be retried immediately and unrelated keys stay isolated.
 */
const inFlightLoads = new Map<string, Promise<unknown>>();

export async function getOrLoadCached<T>(
  key: string,
  loader: () => Promise<T>,
  ttlSeconds = 30,
): Promise<T> {
  const cached = await getCache<T>(key);
  if (cached !== null) return cached;

  const active = inFlightLoads.get(key);
  if (active) return active as Promise<T>;

  const pending: Promise<T> = Promise.resolve()
    .then(loader)
    .then(async (value) => {
      await setCache(key, value, ttlSeconds);
      return value;
    })
    .finally(() => {
      if (inFlightLoads.get(key) === pending) inFlightLoads.delete(key);
    });
  inFlightLoads.set(key, pending);
  return pending;
}
