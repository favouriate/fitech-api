import './instrument.js';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Logger as PinoLogger } from 'nestjs-pino';
import helmet from 'helmet';
import { setupSwagger } from './config/swagger.config.js';

function redactConnectionUrls(text: string): string {
  for (const value of [process.env.DATABASE_URL, process.env.REDIS_URL]) {
    if (value) text = text.replaceAll(value, '[redacted connection URL]');
  }

  return text.replace(/\b(?:postgres(?:ql)?|rediss?):\/\/[^\s"'<>]+/gi, '[redacted connection URL]');
}

async function bootstrap(): Promise<void> {
  // AppModule can throw while loading and validating its environment.
  const { AppModule } = await import('./app.module.js');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    abortOnError: false,
    bufferLogs: true,        // buffer logs until Pino takes over
    rawBody: true,           // needed for webhook signature verification later
  });

  const config = app.get(ConfigService);
  const port = Number(process.env.PORT || 3000);
  const bindHost = '0.0.0.0';
  const nodeEnv = config.get<string>('app.nodeEnv') ?? 'development';
  const allowedOrigins = config.get<string[]>('app.allowedOrigins') ?? [];

  // ─── Logger ──────────────────────────────────────────────────────
  // Attach Pino as the app-wide logger — every Nest log goes through it.
  app.useLogger(app.get(PinoLogger));

  // ─── Security ────────────────────────────────────────────────────
  // Helmet sets secure HTTP headers (X-Frame-Options, HSTS, CSP, etc.)
  app.use(
    helmet({
      contentSecurityPolicy: nodeEnv === 'production' ? undefined : false,
      crossOriginEmbedderPolicy: false, // APIs don't need COEP
      hsts: {
        maxAge: 31_536_000,       // 1 year
        includeSubDomains: true,
        preload: true,
      },
    }),
  );

  if (config.get<boolean>('app.trustProxy')) {
    app.set('trust proxy', 1);
  }

  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'Idempotency-Key',
      'X-Correlation-Id',
    ],
    exposedHeaders: ['X-Correlation-Id'],
    maxAge: 86_400,               // cache preflight for 24h
  });

  // ─── Global Route Prefix ─────────────────────────────────────────
  // All routes prefixed with /v1 — health and docs stay unversioned.
  // Example: POST /v1/auth/login, POST /v1/transfers
  app.setGlobalPrefix('v1', {
    exclude: ['health', 'docs', 'docs-json', 'metrics'],
  });

  // ─── Validation ──────────────────────────────────────────────────
  // Global pipe: whitelist strips unknown props, forbidNonWhitelisted
  // rejects requests with extra fields (prevents mass-assignment attacks).
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
      stopAtFirstError: false,
      validationError: {
        target: false,
        value: false, // never leak submitted values in error responses
      },
    }),
  );

  // ─── Swagger ─────────────────────────────────────────────────────
  // Only expose in non-production. In production, disable or protect.
  setupSwagger(app, config);

  // ─── Graceful Shutdown ───────────────────────────────────────────
  // On SIGTERM/SIGINT, let in-flight requests finish before closing.
  // CRITICAL in production — Kubernetes sends SIGTERM before killing pods.
  app.enableShutdownHooks();

  console.info(`[Bootstrap] Attempting to listen on ${bindHost}:${port}`);
  await app.listen(port, bindHost);

  const logger = new Logger('Bootstrap');
  logger.log(`🚀 Server running at http://localhost:${port}`);
  if (nodeEnv !== 'production') {
    logger.log(`📚 Swagger UI at http://localhost:${port}/docs`);
  }
}

try {
  await bootstrap();
} catch (error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const stack = error instanceof Error ? error.stack : undefined;

  console.error('[Bootstrap] Startup failed', {
    message: redactConnectionUrls(message),
    stack: stack ? redactConnectionUrls(stack) : undefined,
    environment: {
      PORT: process.env.PORT === undefined ? 'undefined' : 'set',
      NODE_ENV: process.env.NODE_ENV === undefined ? 'undefined' : 'set',
      DATABASE_URL: process.env.DATABASE_URL === undefined ? 'undefined' : 'set',
      REDIS_URL: process.env.REDIS_URL === undefined ? 'undefined' : 'set',
      ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS === undefined ? 'undefined' : 'set',
    },
  });

  process.exit(1);
}
