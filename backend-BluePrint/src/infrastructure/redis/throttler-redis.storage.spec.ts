import { readdirSync, readFileSync } from 'fs';
import { join, sep } from 'path';
import type Redis from 'ioredis';
import { ThrottlerRedisStorage } from './throttler-redis.storage';

function fakeRedis() {
  const store = new Map<string, { hits: number; until: number | null }>();
  const live = (key: string) => {
    const entry = store.get(key);
    if (entry?.until != null && entry.until <= Date.now()) store.delete(key);
    return store.get(key);
  };
  const redis = {
    pexpire: jest.fn(async (key: string, ms: number) => {
      const entry = live(key);
      if (entry) entry.until = Date.now() + ms;
    }),
    pipeline: () => {
      const run: Array<() => number> = [];
      return {
        incr: (key: string) =>
          run.push(() => {
            const entry = live(key) ?? { hits: 0, until: null };
            store.set(key, entry);
            return (entry.hits += 1);
          }),
        pttl: (key: string) =>
          run.push(() => {
            const entry = live(key);
            return !entry ? -2 : entry.until === null ? -1 : entry.until - Date.now();
          }),
        exec: async () => run.map((command) => [null, command()]),
      };
    },
  };
  return { redis, store };
}

describe('ThrottlerRedisStorage', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('keeps the counter for the whole window and clears it after', async () => {
    const storage = new ThrottlerRedisStorage(fakeRedis().redis as unknown as Redis);
    await expect(storage.increment('k', 60_000)).resolves.toEqual({
      totalHits: 1,
      timeToExpire: 60,
    });
    jest.advanceTimersByTime(59_000);
    await expect(storage.increment('k', 60_000)).resolves.toEqual({
      totalHits: 2,
      timeToExpire: 1,
    });
    jest.advanceTimersByTime(1_001);
    await expect(storage.increment('k', 60_000)).resolves.toMatchObject({ totalHits: 1 });
  });

  it('repairs a counter that lost its expiry', async () => {
    const { redis, store } = fakeRedis();
    store.set('throttle:k', { hits: 500, until: null });
    const storage = new ThrottlerRedisStorage(redis as unknown as Redis);
    await storage.increment('k', 60_000);
    jest.advanceTimersByTime(60_001);
    await expect(storage.increment('k', 60_000)).resolves.toMatchObject({ totalHits: 1 });
  });
});

describe('Redis contents', () => {
  it('holds request counters only: a cache of business data needs the organisation in its key', () => {
    const src = join(__dirname, '..', '..');
    const users = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
      .filter((f) => /REDIS_CLIENT|ioredis/.test(readFileSync(join(src, f), 'utf8')))
      .map((f) => f.split(sep).join('/'))
      .sort();
    expect(users).toEqual([
      'app.module.ts', // gives the client to the rate limiter
      'infrastructure/redis/redis-health.indicator.ts',
      'infrastructure/redis/redis.constants.ts',
      'infrastructure/redis/redis.module.ts',
      'infrastructure/redis/throttler-redis.storage.ts',
    ]);
  });
});
