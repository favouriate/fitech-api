import { envSchema } from './env.validation.js';
import appConfig from './app.config.js';
import jwtConfig from './jwt.config.js';
import redisConfig from './redis.config.js';
import throttlerConfig from './throttler.config.js';

const valid = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/test',
  JWT_ACCESS_SECRET: 'test-secret-at-least-32-characters-long',
  WEBHOOK_SECRET: 'test-webhook-at-least-16',
};

describe('Environment validation and registered configuration', () => {
  it('retains the webhook secret and applies safe defaults', () => {
    expect(envSchema.parse(valid)).toEqual(
      expect.objectContaining({
        WEBHOOK_SECRET: valid.WEBHOOK_SECRET,
        PORT: 3000,
        ENABLE_SANDBOX_MODE: 'false',
        REDIS_PORT: 6379,
      }),
    );
    expect(
      envSchema.parse({
        ...valid,
        ALLOWED_ORIGINS: ' http://a.test,http://b.test ',
      }).ALLOWED_ORIGINS,
    ).toEqual(['http://a.test', 'http://b.test']);
  });
  it.each([
    { DATABASE_URL: 'https://not-postgres.test' },
    { PORT: 70000 },
    { JWT_ACCESS_SECRET: 'short' },
    { WEBHOOK_SECRET: 'short' },
    { JWT_ACCESS_EXPIRES_IN: 'nonsense' },
    { JWT_REFRESH_EXPIRES_IN: '0ms' },
  ])('rejects invalid environment input %j', (invalid) => {
    expect(envSchema.safeParse({ ...valid, ...invalid }).success).toBe(false);
  });
  it.each([
    '*',
    'https://*.example.com',
    'null',
    '',
    'https://example.com/path',
    'https://user:pass@example.com',
    'javascript:alert(1)',
    'https://example.com,',
  ])('rejects unsafe CORS origin %s', (origin) => {
    expect(
      envSchema.safeParse({ ...valid, ALLOWED_ORIGINS: origin }).success,
    ).toBe(false);
  });
  it('requires explicit origins and limits HTTP to localhost in production', () => {
    expect(
      envSchema.safeParse({ ...valid, NODE_ENV: 'production' }).success,
    ).toBe(false);
    expect(
      envSchema.safeParse({
        ...valid,
        NODE_ENV: 'production',
        ALLOWED_ORIGINS: 'http://frontend.example.com',
      }).success,
    ).toBe(false);
    expect(
      envSchema.parse({
        ...valid,
        NODE_ENV: 'production',
        ALLOWED_ORIGINS:
          'http://localhost:3000,https://openpay-fintech.netlify.app',
      }).ALLOWED_ORIGINS,
    ).toEqual(['http://localhost:3000', 'https://openpay-fintech.netlify.app']);
  });
  it('supports authenticated Redis TLS URLs', () => {
    const before = { ...process.env };
    try {
      process.env.REDIS_URL =
        'rediss://default:p%40ss@cache.example.com:6380/2';
      expect(redisConfig()).toMatchObject({
        host: 'cache.example.com',
        port: 6380,
        username: 'default',
        password: 'p@ss',
        db: 2,
        tls: {},
      });
      expect(
        envSchema.safeParse({
          ...valid,
          REDIS_URL: 'https://cache.example.com',
        }).success,
      ).toBe(false);
    } finally {
      process.env = before;
    }
  });
  it('enables TLS for an Upstash host without requiring a URL or TLS flag', () => {
    const before = { ...process.env };
    try {
      delete process.env.REDIS_URL;
      delete process.env.REDIS_TLS;
      process.env.REDIS_HOST = 'example.upstash.io';
      process.env.REDIS_PORT = '6379';
      expect(redisConfig()).toMatchObject({
        host: 'example.upstash.io',
        port: 6379,
        tls: {},
      });
      process.env.REDIS_HOST = 'localhost';
      expect(redisConfig()).not.toHaveProperty('tls');
    } finally {
      process.env = before;
    }
  });
  it('exposes application, JWT, Redis and throttle configuration', () => {
    const prior = { ...process.env };
    try {
      delete process.env.PORT;
      delete process.env.REDIS_HOST;
      delete process.env.REDIS_PORT;
      expect(appConfig()).toBeDefined();
      expect(jwtConfig()).toBeDefined();
      expect(redisConfig()).toMatchObject({ host: 'localhost', port: 6379 });
      expect(throttlerConfig().throttlers).toHaveLength(3);
      process.env.PORT = '3456';
      process.env.REDIS_HOST = 'redis';
      process.env.REDIS_PORT = '6380';
      expect(appConfig().port).toBe(3456);
      expect(redisConfig()).toMatchObject({ host: 'redis', port: 6380 });
    } finally {
      process.env = prior;
    }
  });
});
