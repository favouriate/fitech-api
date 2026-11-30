import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { RedisThrottleStorage } from '../src/config/redis-throttle.storage.js';

// Two independent Redis clients represent separate Cloud Run instances.
describe('Distributed Redis rate limits', () => {
  let first: RedisThrottleStorage;
  let second: RedisThrottleStorage;
  beforeAll(async () => {
    const config = new ConfigService({ REDIS_URL: process.env.REDIS_URL });
    first = new RedisThrottleStorage(config);
    second = new RedisThrottleStorage(config);
    await Promise.all([first.onModuleInit(), second.onModuleInit()]);
  });
  afterAll(() => {
    first?.onModuleDestroy();
    second?.onModuleDestroy();
  });

  it('allows exactly five simultaneous requests across both instances', async () => {
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        (index % 2 ? first : second).increment(key, 60_000, 5, 60_000, 'short'),
      ),
    );
    expect(results.filter((result) => !result.isBlocked)).toHaveLength(5);
    expect(results.filter((result) => result.isBlocked)).toHaveLength(5);
    expect(
      (await second.increment(key, 60_000, 5, 60_000, 'short')).isBlocked,
    ).toBe(true);
    expect(
      (await second.increment(randomUUID(), 60_000, 5, 60_000, 'short'))
        .isBlocked,
    ).toBe(false);
  });

  it('expires counters and blocks without permanently locking the client', async () => {
    const key = randomUUID();
    await first.increment(key, 100, 1, 100, 'short');
    expect((await second.increment(key, 100, 1, 100, 'short')).isBlocked).toBe(
      true,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 200));
    expect((await first.increment(key, 100, 1, 100, 'short')).isBlocked).toBe(
      false,
    );
  });

  it('returns a safe service error instead of bypassing limits on connection failure', async () => {
    const disconnected = new RedisThrottleStorage(
      new ConfigService({ REDIS_URL: process.env.REDIS_URL }),
    );
    disconnected.onModuleDestroy();
    await expect(
      disconnected.increment(randomUUID(), 1000, 5, 1000, 'short'),
    ).rejects.toThrow('Rate limiting temporarily unavailable');
  });
});
