import { createMock } from '@golevelup/ts-jest';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { TokenType, type Token, type User } from '@prisma/client';
import { createHash } from 'node:crypto';
import { validate } from 'class-validator';
import { PrismaService } from '../../prisma/prisma.service.js';
import { UsersService } from '../users/users.service.js';
import { AuthService } from './auth.service.js';
import { VerifyEmailDto } from './dto/action-token.dto.js';

const rawToken = 'a'.repeat(64);
const stored: Token = {
  id: 'token-id',
  userId: 'user-id',
  tokenHash: createHash('sha256').update(rawToken).digest('hex'),
  type: TokenType.VERIFY_EMAIL,
  expiresAt: new Date(Date.now() + 60_000),
  consumedAt: null,
};

describe('Email verification', () => {
  const prisma = createMock<PrismaService>();
  const users = createMock<UsersService>();
  const service = new AuthService(
    prisma,
    users,
    createMock<JwtService>(),
    createMock<ConfigService>(),
  );
  let output: jest.SpyInstance;
  beforeEach(() => {
    jest.resetAllMocks();
    output = jest.spyOn(console, 'log').mockImplementation(() => undefined);
    prisma.$transaction.mockImplementation(async (callback) => {
      if (typeof callback !== 'function')
        throw new Error('Expected transaction callback');
      return callback(prisma);
    });
    prisma.token.findUnique.mockResolvedValue(stored);
    prisma.token.updateMany.mockResolvedValue({ count: 1 });
    prisma.user.findUnique.mockResolvedValue(
      createMock<User>({ id: stored.userId, isVerified: false }),
    );
  });
  afterEach(() => output.mockRestore());

  it('stores only a SHA-256 hash and gives verification tokens a 24-hour lifetime', async () => {
    const before = Date.now();
    await service.sendVerificationEmail(stored.userId);
    const data = prisma.token.create.mock.calls[0][0].data;
    expect(data.type).toBe(TokenType.VERIFY_EMAIL);
    expect(data.expiresAt).toBeInstanceOf(Date);
    expect((data.expiresAt as Date).getTime()).toBeGreaterThanOrEqual(
      before + 86_400_000,
    );
    const logged = String(output.mock.calls[0][0]).split(' ').at(-1) ?? '';
    expect(logged).toMatch(/^[a-f0-9]{64}$/);
    expect(data.tokenHash).toBe(
      createHash('sha256').update(logged).digest('hex'),
    );
    expect(data.tokenHash).not.toBe(logged);
  });

  it('does not emit raw credentials in production logs', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      await service.sendVerificationEmail(stored.userId);
      expect(output).not.toHaveBeenCalled();
    } finally {
      process.env.NODE_ENV = previous;
    }
  });

  it('consumes a valid token and verifies its user in one transaction', async () => {
    await service.verifyEmail(rawToken);
    expect(prisma.token.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ consumedAt: null }),
      }),
    );
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: stored.userId },
      data: { isVerified: true },
    });
  });

  it.each([
    null,
    { ...stored, consumedAt: new Date() },
    { ...stored, expiresAt: new Date(0) },
    { ...stored, type: TokenType.RESET_PASSWORD },
  ])(
    'rejects missing, used, expired, and wrong-purpose verification tokens',
    async (token) => {
      prisma.token.findUnique.mockResolvedValue(token);
      await expect(service.verifyEmail(rawToken)).rejects.toThrow(
        'Invalid or expired token',
      );
      expect(prisma.user.update).not.toHaveBeenCalled();
    },
  );

  it('rejects a concurrent consumption loser before updating the user', async () => {
    prisma.token.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.verifyEmail(rawToken)).rejects.toThrow(
      'Invalid or expired token',
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('validates verification token shape', async () => {
    expect(
      await validate(Object.assign(new VerifyEmailDto(), { token: rawToken })),
    ).toHaveLength(0);
    expect(
      (
        await validate(
          Object.assign(new VerifyEmailDto(), { token: 'invalid' }),
        )
      ).length,
    ).toBeGreaterThan(0);
  });
});
