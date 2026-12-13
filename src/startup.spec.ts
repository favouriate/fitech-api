import { runStartup } from './startup.js';

describe('startup diagnostics', () => {
  const previousEnv = process.env;
  const exitSignal = new Error('Process exited');

  beforeEach(() => {
    process.env = { ...previousEnv };
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    jest.spyOn(process, 'exit').mockImplementation(() => { throw exitSignal; });
  });

  afterEach(() => {
    process.env = previousEnv;
    jest.restoreAllMocks();
  });

  it('lets a successful bootstrap finish without logging an error', async () => {
    await runStartup(async () => undefined);
    expect(console.error).not.toHaveBeenCalled();
    expect(process.exit).not.toHaveBeenCalled();
  });

  it('redacts connection URLs from the message and stack and reports variable presence', async () => {
    process.env.DATABASE_URL = 'postgresql://user:database-test-secret@db.test/main';
    process.env.PORT = '8080';
    process.env.NODE_ENV = 'production';
    process.env.ALLOWED_ORIGINS = 'https://app.example.test';
    delete process.env.REDIS_URL;
    const alternateUrl = 'rediss://default:redis-test-secret@cache.test:6379';
    const failure = new Error(`Cannot connect: ${process.env.DATABASE_URL} or ${alternateUrl}`);

    await expect(runStartup(async () => { throw failure; })).rejects.toBe(exitSignal);

    const [label, details] = jest.mocked(console.error).mock.calls[0];
    expect(label).toBe('[Bootstrap] Startup failed');
    expect(details).toMatchObject({
      message: 'Cannot connect: [redacted connection URL] or [redacted connection URL]',
      stack: expect.stringContaining('[redacted connection URL]'),
      environment: {
        PORT: 'set', NODE_ENV: 'set', DATABASE_URL: 'set',
        REDIS_URL: 'undefined', ALLOWED_ORIGINS: 'set',
      },
    });
    expect(JSON.stringify(details)).not.toMatch(/database-test-secret|redis-test-secret/);
    expect(process.exit).toHaveBeenCalledWith(1);
  });

  it('reports failures thrown as plain values without a stack', async () => {
    process.env.REDIS_URL = 'redis://cache.test:6379';
    delete process.env.DATABASE_URL;
    delete process.env.PORT;
    delete process.env.NODE_ENV;
    delete process.env.ALLOWED_ORIGINS;

    await expect(runStartup(async () => { throw 'Startup unavailable'; })).rejects.toBe(exitSignal);

    expect(console.error).toHaveBeenCalledWith('[Bootstrap] Startup failed', {
      message: 'Startup unavailable',
      stack: undefined,
      environment: {
        PORT: 'undefined', NODE_ENV: 'undefined', DATABASE_URL: 'undefined',
        REDIS_URL: 'set', ALLOWED_ORIGINS: 'undefined',
      },
    });
    expect(process.exit).toHaveBeenCalledWith(1);
  });
});
