# Fitech API Architecture

## Deployment model

Fitech is a NestJS modular monolith. HTTP handlers and BullMQ workers run in one application process, backed by PostgreSQL and Redis. The payment-provider implementation is simulated.

```mermaid
flowchart TD
    Client[Frontend or API client] --> HTTP[HTTP controllers and guards]
    Callback[Signed payment callback] --> HTTP
    subgraph App[One NestJS application process]
        HTTP --> Auth[Auth and Users]
        HTTP --> Wallets[Wallets]
        HTTP --> Transfers[Transfers]
        HTTP --> Funding[Funding]
        HTTP --> Webhooks[Webhooks]
        Webhooks --> Funding
        Wallets --> Ledger[Ledger]
        Transfers --> Ledger
        Funding --> Ledger
        Funding --> Provider[Simulated provider]
        Notifications[Notification worker] --> Placeholder[Logging placeholder]
        Expiration[Funding expiration worker] --> Funding
    end
    Auth --> DB[(PostgreSQL)]
    Wallets --> DB
    Transfers --> DB
    Funding --> DB
    Webhooks --> DB
    Ledger --> DB
    Transfers --> Queue[(Redis and BullMQ)]
    Funding --> Queue
    Queue --> Notifications
    Queue --> Expiration
    HTTP -.-> Telemetry[Pino, Prometheus, Sentry, OpenTelemetry]
```

## Module responsibilities

| Module | Responsibility |
| --- | --- |
| Auth / Users | Password verification, user projection, access tokens, refresh sessions |
| Wallets | NGN wallet creation, ownership checks, balance and ledger history reads |
| Ledger | Posting insertion through the caller's transaction and balance aggregation |
| Transfers | Request-bound idempotency and atomic internal transfers |
| Funding | Simulated initiation, locked confirmation/failure, pending-record expiration |
| Webhooks | Raw-body HMAC verification, persisted event deduplication, settlement-field checks |
| Notifications | BullMQ transfer-notification logging placeholder |
| Metrics / Health | HTTP/business metrics and PostgreSQL health checking |

Prisma is a global persistence provider. Wallets, Transfers, and Funding use Ledger; Webhooks delegates confirmation to Funding. Modules communicate through injected services, not network calls.

## Request lifecycle

Body parsing and raw-body capture precede middleware, guards, interceptors, validation pipes, controllers, and services. JWT and throttling guards are global. The webhook signature guard runs before DTO validation, but after request parsing.

The application uses a `/v1` prefix. Health and metrics remain unprefixed, and Swagger is available only outside production.

## Internal transfer lifecycle

1. Require an idempotency key and validate the exact decimal-string amount.
2. Hash the receiver and normalized amount; replay only a matching completed user/request.
3. Reserve the key before beginning the financial transaction.
4. Start a PostgreSQL serializable transaction.
5. Lock both wallet rows with `SELECT ... FOR UPDATE` in sorted ID order.
6. Recheck ownership, wallet status, currency, and distinct sender/receiver.
7. Aggregate the sender's ledger balance inside the transaction and reject insufficient funds.
8. Insert equal debit and credit entries with one reference.
9. Insert the completed transfer and store the idempotent response in the same transaction.
10. Commit, then attempt notification enqueueing.

Supported Prisma write-conflict errors are retried up to three transaction attempts. The debit, credit, transfer, and completed replay response share an atomic commit boundary.

The sequence below shows a successful new transfer. Completed matching retries return the stored response before financial posting.

```mermaid
sequenceDiagram
    participant Client
    participant API as Transfers service
    participant DB as PostgreSQL
    participant Queue as Redis and BullMQ
    Client->>API: Transfer with amount and idempotency key
    API->>DB: Look up key and reserve STARTED operation
    API->>DB: BEGIN SERIALIZABLE
    API->>DB: Lock wallet rows in sorted order
    API->>DB: Check ownership, status, currency and ledger balance
    API->>DB: Insert debit, credit and completed transfer
    API->>DB: Store FINISHED idempotency response
    API->>DB: COMMIT
    API->>Queue: Attempt notification enqueue
    Note over DB,Queue: Separate operations; no transactional outbox
    API-->>Client: 202 with completed transfer
```

## Financial representation and funding

Money inputs and responses use decimal strings. Financial columns use PostgreSQL `DECIMAL(19,4)` and calculations use Prisma.Decimal. Wallet balances are credits minus debits, with no persisted balance column.

Transfers contain business-operation metadata; ledger entries contain wallet postings. Funding records contain the simulated provider lifecycle. Ledger references associate postings by convention rather than journal foreign keys.

Confirmation locks the funding record and wallet, checks the pending state, inserts a wallet credit, and marks funding completed in one serializable transaction. Callbacks require raw-body HMAC-SHA256 verification, event deduplication, and matching funding amount/currency.

The scheduled funding worker expires pending records older than 15 minutes. It does not query provider settlements or perform financial reconciliation.

## Redis and workers

Producers use `REDIS_URL`, `maxRetriesPerRequest: 1`, `enableOfflineQueue: false`, and a five-second connection timeout. Workers explicitly use `REDIS_URL` and `maxRetriesPerRequest: null`; their options resolve after environment configuration loads. A connection timeout is not an end-to-end queue-operation deadline.

## Current guarantee boundaries

- Internal transfers have paired postings; funding lacks a balancing settlement-account entry.
- Services append ledger rows, but database-level update/delete prevention is not implemented.
- Parent deletion restrictions protect users with wallets and wallets with ledger entries; they do not make individual postings immutable.
- There is no journal/account model, reversal workflow, or real payment-provider adapter.
- A crash can strand a pre-transaction idempotency reservation; expiration recovery is not implemented.
- Database commit and queue submission are separate; no transactional outbox guarantees notification delivery.
- Notification handling logs transfer details rather than sending email; funding notifications have no delivery handler.
- Failed/pending webhook events rely on redelivery rather than an autonomous recovery worker.
- Logout revokes refresh sessions; existing access tokens remain valid until expiration.

## Build and release

CI checks TypeScript, lint, unit-test coverage, E2E behavior, and Docker buildability. The deployment workflow calls reusable CI before publishing multi-architecture images to GHCR. It does not perform a Cloud Run rollout.

The runtime container uses a non-root account and `dumb-init`. Startup runs Prisma deployment migrations before launching the application. Cloud Run worker CPU availability, backup/restore procedures, and operational recovery require deployment-specific configuration.

## Database relationships

Only declared foreign-key relationships are shown. Transfer wallet IDs and ledger references are application-level links, not foreign keys. Wallets enforce uniqueness on `(userId, currency)`. Fields are a subset; the Prisma schema defines complete types and nullability.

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
