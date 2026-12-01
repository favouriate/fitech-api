import {
  Injectable,
  Module,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { Redis } from 'ioredis';
import type { RedisOptions } from 'ioredis';

// One atomic operation across all API instances. Both keys share a Redis Cluster slot.
const INCREMENT = `
local blocked = redis.call('PTTL', KEYS[2])
if blocked > 0 then
  return {tonumber(redis.call('GET', KEYS[1]) or '0'), math.max(redis.call('PTTL', KEYS[1]), 0), 1, blocked}
end
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local remaining = redis.call('PTTL', KEYS[1])
if hits > tonumber(ARGV[2]) then
  local duration = tonumber(ARGV[3])
  if duration > 0 then
    redis.call('SET', KEYS[2], '1', 'PX', duration)
    return {hits, remaining, 1, duration}
  end
  return {hits, remaining, 1, remaining}
end
return {hits, remaining, 0, 0}
`;

@Injectable()
export class RedisThrottleStorage
  implements ThrottlerStorage, OnModuleInit, OnModuleDestroy
{
  private readonly redis: Redis;
  private initialization?: Promise<void>;

  constructor(config: ConfigService) {
    const options: RedisOptions = {
      ...config.get<RedisOptions>('redis'),
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      connectTimeout: 5000,
      commandTimeout: 5000,
    };
    const url = config.get<string>('REDIS_URL');
    this.redis = url ? new Redis(url, options) : new Redis(options);
    // ioredis emits connection errors separately; never log credential-bearing errors.
    this.redis.on('error', () => undefined);
  }

  onModuleInit(): Promise<void> {
    // ThrottlerModule exposes this same object under its storage provider token.
    // Nest can therefore invoke the lifecycle hook more than once.
    return (this.initialization ??= this.initialize());
  }

  private async initialize(): Promise<void> {
    try {
      await this.redis.connect();
    } catch {
      this.redis.disconnect();
      throw new Error('Unable to initialize Redis rate limiting');
    }
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ) {
    const prefix = `fitech:throttle:{${key}}:${throttlerName}`;
    try {
      const result: unknown = await this.redis.eval(
        INCREMENT,
        2,
        `${prefix}:hits`,
        `${prefix}:blocked`,
        ttl,
        limit,
        blockDuration,
      );
      if (
        !Array.isArray(result) ||
        result.length !== 4 ||
        !result.every(
          (value: unknown) =>
            typeof value === 'number' && Number.isFinite(value),
        )
      ) {
        throw new Error('Invalid Redis throttle result');
      }
      const [totalHits, remaining, blocked, blockRemaining] =
        result as number[];
      return {
        totalHits,
        timeToExpire: Math.ceil(Math.max(remaining, 0) / 1000),
        isBlocked: blocked === 1,
        timeToBlockExpire: Math.ceil(Math.max(blockRemaining, 0) / 1000),
      };
    } catch {
      // Never silently bypass rate limits when Redis is unavailable.
      throw new ServiceUnavailableException(
        'Rate limiting temporarily unavailable',
      );
    }
  }
}

@Module({
  imports: [ConfigModule],
  providers: [RedisThrottleStorage],
  exports: [RedisThrottleStorage],
})
export class RedisThrottleModule {}
