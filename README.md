# 🏦 Fitech API — Production-Grade Fintech Backend

<!-- CI badge placeholder: replace the image URL with https://github.com/favouriate/fitech-api/actions/workflows/ci.yml/badge.svg when ready. -->
[![CI placeholder](https://img.shields.io/badge/CI-placeholder-lightgrey)](https://github.com/favouriate/fitech-api/actions/workflows/ci.yml)

🚀 **Live API:** [Health endpoint](https://fitech-api-51485910820.europe-west2.run.app/health)

Hosted on Google Cloud Run's free tier; allow approximately 10–15 seconds for a cold start.

## Overview

Fitech is an NGN digital-wallet API built as a NestJS modular monolith, with financial correctness expressed through precise money representation, explicit authorization, and transactional posting. Internal transfers use paired debit/credit ledger entries committed in one ACID transaction, while balances are calculated from the ledger. The project is an MVP using production-oriented engineering patterns; funding currently uses a simulated payment provider.

## Core Features

- **Double-entry postings for internal transfers:** Each successful transfer writes an equal debit and credit with a shared reference. Wallet balances are derived from ledger entries rather than stored in a mutable balance column.
- **ACID transactions:** Money movements use PostgreSQL `SELECT ... FOR UPDATE` pessimistic locking and `Serializable` isolation. Transfers acquire wallet locks in deterministic order, check funds inside the transaction, and retry supported write conflicts up to three attempts.
- **Idempotency:** Every transfer requires an `Idempotency-Key` header. Completed requests retain a response bound to the authenticated user and a normalized request hash; matching retries replay that result.
- **Security:** Argon2id password hashing, JWT access tokens, opaque refresh-token rotation with hashed storage and reuse detection, resource ownership checks, DTO validation, rate limiting, and Helmet headers.
- **Authenticated webhooks:** HMAC-SHA256 verification over the raw request body, timing-safe signature comparison, event-ID deduplication, and funding amount/currency checks.
- **Funding lifecycle:** Pending, completed, failed, and expired states, with locked confirmation and scheduled expiration of stale pending records.
- **Background processing:** BullMQ notification and funding-expiration workers, with separate Redis retry settings for producers and consumers.
- **Observability:** Pino structured logging, Prometheus HTTP/business metrics, OpenTelemetry tracing, Sentry integration, and a PostgreSQL-backed health endpoint.

**Accounting scope:** Current services append ledger entries, but database-level immutability is not enforced. Funding currently posts a single wallet credit; settlement accounts, balanced funding journals, reversals, and provider settlement reconciliation are not implemented. Notification delivery is a logging placeholder.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Runtime | Node.js 24.9+ and npm 11+ |
| Application | NestJS 12, TypeScript 6, native ESM |
| Database | PostgreSQL 16, Prisma ORM 6, `DECIMAL(19,4)` money columns |
| Queues | Redis 7, BullMQ, ioredis |
| Authentication | Argon2id, JWT access tokens, opaque refresh tokens |
| Validation and API docs | class-validator, class-transformer, Zod, Swagger/OpenAPI |
| Testing | Jest, Supertest, Testcontainers |
| Observability | Pino, Prometheus, OpenTelemetry, Sentry; Jaeger for local tracing |
| Packaging and CI | Docker, Docker Compose, GitHub Actions, GitHub Container Registry |
| Demo hosting | Google Cloud Run |

## Local Development Setup

### Prerequisites

- Node.js **24.9.0 or newer** and npm **11 or newer**.
- Docker with a running daemon and Docker Compose.
- Git.

### 1. Clone and install

```bash
git clone https://github.com/favouriate/fitech-api.git
cd fitech-api
npm install
```

Installation runs `prisma generate` through the project's `postinstall` script.

### 2. Configure the environment

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

On PowerShell, use `Copy-Item .env.example .env` instead.

Update the local configuration:

- Set `NODE_ENV=development`.
- Configure `DATABASE_URL` using the local Compose database credentials, database `fitech_db`, host `localhost`, and port **5433**. The container listens on 5432; Compose publishes it on 5433.
- Add `REDIS_URL=redis://localhost:6379`. The application and workers consume this URL; the template's host/port fields alone do not configure their connections.
- Generate your own `JWT_ACCESS_SECRET` of at least 32 characters and `WEBHOOK_SECRET` of at least 16 characters.
- Set `ALLOWED_ORIGINS` to your frontend's origin, or a comma-separated list of allowed origins.
- Configure `SENTRY_DSN` and `OTEL_EXPORTER_OTLP_ENDPOINT` if using external telemetry. Local Jaeger accepts OTLP HTTP at `http://localhost:4318/v1/traces`.

Keep `.env` private and out of version control.

### 3. Start infrastructure

```bash
docker compose up -d
```

The development Compose file starts PostgreSQL 16, Redis 7, and Jaeger. Jaeger's UI is available at `http://localhost:16686`.

### 4. Apply database migrations

```bash
npx prisma migrate dev
```

### 5. Start the API

```bash
npm run start:dev
```

| Resource | Local URL |
| --- | --- |
| API prefix | `http://localhost:3000/v1` |
| Swagger UI | `http://localhost:3000/docs` |
| OpenAPI JSON | `http://localhost:3000/docs-json` |
| Health | `http://localhost:3000/health` |
| Prometheus metrics | `http://localhost:3000/metrics` |

Swagger is disabled when `NODE_ENV=production`. Import the collection and environment template in [postman/](postman/) for a guided request flow.

Money inputs use decimal strings, for example `"500.0000"`, rather than JSON numbers. Internal transfers use `POST /v1/transfers` with a bearer access token and an `Idempotency-Key` header.

## Testing

Unit tests exercise authentication, ownership boundaries, ledger arithmetic, transfer orchestration, funding state transitions, webhook signatures, and configuration. E2E tests use **Testcontainers** to start isolated PostgreSQL 16 and Redis 7 instances, apply migrations, and exercise HTTP requests through Supertest.

The concurrency E2E scenario seeds a sender with exactly `500.0000` NGN and submits two competing transfers with distinct idempotency keys using `Promise.all()`. It asserts one accepted transfer, one insufficient-balance response, a zero sender balance, and exactly one matching debit/credit pair. This exercises the real database transaction path; it does not guarantee identical request arrival timestamps or replace broader contention and crash-recovery testing.

```bash
# Unit tests
npm run test

# Unit tests with coverage
npm run test:cov

# E2E tests — requires a running Docker daemon
npm run test:e2e

# Concurrent-transfer scenario only
npm run test:e2e -- --runTestsByPath test/transfers.concurrency.e2e-spec.ts

# Full TypeScript and lint checks
npx tsc --noEmit
npm run lint

# Compile the application
npm run build
```

Coverage thresholds are configured at 80% for branches, functions, lines, and statements. No fixed coverage percentage or capacity claim is implied here; use the CI results for a specific commit.

## Architecture & Database

See [Architecture and financial guarantees](docs/ARCHITECTURE.md) for module responsibilities, the transfer lifecycle, transaction boundaries, and current limitations.

The diagram summarizes all eight Prisma models and their declared foreign-key relationships. `Wallet` additionally enforces uniqueness on `(userId, currency)`. Transfer wallet identifiers and ledger references are application-level links rather than declared foreign keys. Fields shown are a subset; see [the Prisma schema](prisma/schema.prisma) for complete definitions and nullability.

```mermaid
erDiagram
    User ||--o{ Wallet : owns
    User ||--o{ RefreshToken : has
    User ||--o{ IdempotencyKey : owns
    Wallet ||--o{ LedgerEntry : contains
    Wallet ||--o{ Funding : receives

    User {
        String id PK
        String email UK
        Boolean isVerified
        DateTime createdAt
    }
    Wallet {
        String id PK
        String userId FK
        String currency
        WalletStatus status
    }
    LedgerEntry {
        String id PK
        String walletId FK
        Decimal amount
        Direction direction
        String reference
        DateTime createdAt
    }
    Transfer {
        String id PK
        String senderWalletId
        String receiverWalletId
        Decimal amount
        String currency
        TransferStatus status
        String reference UK
    }
    Funding {
        String id PK
        String walletId FK
        String reference UK
        Decimal amount
        String currency
        FundingStatus status
        String provider
        String providerRef
    }
    RefreshToken {
        String id PK
        String userId FK
        String tokenHash UK
        DateTime expiresAt
        DateTime revokedAt
    }
    IdempotencyKey {
        String id PK
        String userId FK
        String key UK
        String requestHash
        IdempotencyStatus status
        Json responseBody
        DateTime expiresAt
    }
    WebhookEvent {
        String id PK
        String eventId UK
        String provider
        String eventType
        Json payload
        String status
        DateTime processedAt
    }
```

### CI/CD and container lifecycle

1. **CI:** GitHub Actions runs TypeScript checking, lint, unit tests with coverage, and Testcontainers E2E tests, followed by a Docker build.
2. **Release gate:** On `main` pushes or manual dispatch, the deployment workflow calls reusable CI. Its `build-and-push` job depends on those checks succeeding.
3. **Image publication:** Docker Buildx builds `linux/amd64` and `linux/arm64` images and publishes them to GHCR with commit and branch tags.
4. **Runtime:** The multi-stage image runs as a non-root user under `dumb-init`. Its entrypoint applies `prisma migrate deploy` before starting `node dist/main.js`.

The demo is hosted on Google Cloud Run. The checked-in workflow publishes images; Cloud Run rollout is managed separately. HTTP handlers and BullMQ workers run in the same application process.

## Proof of Work

Screenshot placeholders are listed below. Add sanitized captures, then uncomment the image links; no screenshots are included yet.

### Postman request flow

Capture registration, authentication, funding simulation, and transfer responses using the included Postman collection. Remove tokens and personal data before publishing.

<!-- ![Postman Tests](docs/images/postman.png) -->

### Google Cloud Run deployment

Capture the service revision and health status without exposing environment values, credentials, or account details.

<!-- ![Cloud Run](docs/images/cloud-run.png) -->
