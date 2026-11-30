import request from 'supertest';
import { createHash, randomBytes } from 'node:crypto';
import { TokenType } from '@prisma/client';
import * as argon2 from 'argon2';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { createApp, password, registerAndLogin } from './helpers/e2e-app.js';
import type { E2eApp } from './helpers/e2e-app.js';

describe('Email verification and password recovery (real PostgreSQL)', () => {
  let app: E2eApp;
  let prisma: PrismaService;
  beforeAll(async () => {
    app = await createApp();
    prisma = app.get(PrismaService);
  });
  afterAll(async () => {
    await app?.close();
  });

  async function seedToken(
    userId: string,
    type: TokenType,
    expiresAt = new Date(Date.now() + 60_000),
  ) {
    const rawToken = randomBytes(32).toString('hex');
    await prisma.token.create({
      data: {
        userId,
        type,
        expiresAt,
        tokenHash: createHash('sha256').update(rawToken).digest('hex'),
      },
    });
    return rawToken;
  }

  it('automatically creates verification tokens and accepts a token only once under concurrency', async () => {
    const user = await registerAndLogin(app);
    const issued = await prisma.token.findFirstOrThrow({
      where: { userId: user.id, type: TokenType.VERIFY_EMAIL },
    });
    expect(issued.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    const token = await seedToken(user.id, TokenType.VERIFY_EMAIL);
    const results = await Promise.all(
      [0, 1].map(() =>
        request(app.getHttpServer())
          .post('/v1/auth/verify-email')
          .send({ token }),
      ),
    );
    expect(results.map((response) => response.status).sort()).toEqual([
      200, 400,
    ]);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } }))
        .isVerified,
    ).toBe(true);
  });

  it('resets a password once, revokes refresh tokens and rejects old credentials', async () => {
    const user = await registerAndLogin(app);
    const token = await seedToken(user.id, TokenType.RESET_PASSWORD);
    const newPassword = 'NewStr0ng!Password';
    const results = await Promise.all(
      [0, 1].map(() =>
        request(app.getHttpServer())
          .post('/v1/auth/reset-password')
          .send({ token, newPassword }),
      ),
    );
    expect(results.map((response) => response.status).sort()).toEqual([
      200, 400,
    ]);
    const updated = await prisma.user.findUniqueOrThrow({
      where: { id: user.id },
    });
    expect(await argon2.verify(updated.passwordHash, newPassword)).toBe(true);
    expect(
      await prisma.refreshToken.count({
        where: { userId: user.id, revokedAt: null },
      }),
    ).toBe(0);
    await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .send({ refreshToken: user.refreshToken })
      .expect(401);
    await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ email: user.email, password })
      .expect(401);
    await request(app.getHttpServer())
      .post('/v1/auth/login')
      .send({ email: user.email, password: newPassword })
      .expect(200);
  });

  it('rejects expired/wrong-purpose tokens and malformed request bodies', async () => {
    const user = await registerAndLogin(app);
    const expired = await seedToken(
      user.id,
      TokenType.VERIFY_EMAIL,
      new Date(0),
    );
    await request(app.getHttpServer())
      .post('/v1/auth/verify-email')
      .send({ token: expired })
      .expect(400);
    const verification = await seedToken(user.id, TokenType.VERIFY_EMAIL);
    await request(app.getHttpServer())
      .post('/v1/auth/reset-password')
      .send({ token: verification, newPassword: 'NewStr0ng!Password' })
      .expect(400);
    await request(app.getHttpServer())
      .post('/v1/auth/reset-password')
      .send({ token: verification, newPassword: 'weak', isVerified: true })
      .expect(400);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: user.id } }))
        .isVerified,
    ).toBe(false);
    const known = await request(app.getHttpServer())
      .post('/v1/auth/request-password-reset')
      .send({ email: user.email })
      .expect(200);
    const unknown = await request(app.getHttpServer())
      .post('/v1/auth/request-password-reset')
      .send({ email: `${randomBytes(8).toString('hex')}@example.com` })
      .expect(200);
    expect(known.body).toEqual(unknown.body);
  });
});
