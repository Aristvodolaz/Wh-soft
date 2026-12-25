import { Inject, Injectable } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from './redis.constants';

/**
 * Redis-backed throttler storage.
 * Safe for multi-instance / Kubernetes deployments — all instances
 * share the same rate-limit counters via Redis.
 *
 * Registered in AppModule as ThrottlerModule storage option.
 */
@Injectable()
export class ThrottlerRedisStorage implements ThrottlerStorage {
  constructor(@Inject(REDIS_CLIENT) private readonly redis: Redis) {}

  async increment(key: string, ttl: number): Promise<ThrottlerStorageRecord> {
    const redisKey = `throttle:${key}`;

    const pipeline = this.redis.pipeline();
    pipeline.incr(redisKey);
    pipeline.pttl(redisKey);

    const results = await pipeline.exec();
    const totalHits = (results?.[0]?.[1] as number) ?? 1;
    const pttlResult = (results?.[1]?.[1] as number) ?? -1;

    // `ttl` is in milliseconds. A counter without expiry is the first hit, or one whose expiry was lost
    // when a process died here: both get a full window, so no client stays blocked forever.
    if (pttlResult < 0) {
      await this.redis.pexpire(redisKey, ttl);
    }

    const timeToExpire = pttlResult > 0 ? Math.ceil(pttlResult / 1000) : Math.ceil(ttl / 1000);

    return { totalHits, timeToExpire };
  }
}
