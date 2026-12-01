import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { randomUUID } from 'node:crypto';
import {
  RedisThrottleModule,
  RedisThrottleStorage,
} from '../src/config/redis-throttle.storage.js';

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

  it('boots Nest with the same Redis storage registered by both modules', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        ThrottlerModule.forRootAsync({
          imports: [RedisThrottleModule],
          inject: [RedisThrottleStorage],
          useFactory: (storage: RedisThrottleStorage) => ({
            storage,
            throttlers: [{ name: 'short', ttl: 60_000, limit: 5 }],
          }),
        }),
      ],
    })
      .overrideProvider(ConfigService)
      .useValue(new ConfigService({ REDIS_URL: process.env.REDIS_URL }))
      .compile();
    const app = module.createNestApplication();
    app.useLogger(false);
    try {
      await expect(app.init()).resolves.toBe(app);
      await expect(
        app
          .get(RedisThrottleStorage)
          .increment(randomUUID(), 60_000, 5, 60_000, 'short'),
      ).resolves.toMatchObject({ isBlocked: false });
    } finally {
      await app.close();
    }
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
