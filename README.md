# CommerceX — Enterprise E-commerce API Platform

CommerceX is a production-grade, modular monolith e-commerce REST API built with **Node.js, Express, TypeScript, PostgreSQL, Prisma, Redis, and BullMQ**. It is engineered to power an online retail business or multi-vendor marketplace with strict concurrency controls, idempotent payment/checkout flows, asynchronous background processing, and full observability.

---

## System Architecture

```mermaid
flowchart LR
    Client["Web / Mobile / Admin"] -->|"HTTPS + Idempotency-Key"| API["Express API (v1)"]
    Gateway["Paystack / Flutterwave"] -->|"Signed Webhooks"| API

    subgraph Middleware["Cross-Cutting Pipeline"]
        ReqID["Request ID & Pino"] --> RL["Redis Rate Limiter"]
        RL --> Auth["JWT Auth & RBAC"]
        Auth --> Idem["Idempotency Guard"]
        Idem --> Val["Zod Validation"]
    end

    API --> Middleware
    Middleware --> Modules["Domain Modules"]

    Modules -->|"ACID TX + FOR UPDATE"| PG[("PostgreSQL 16")]
    Modules -->|"Versioned Cache-Aside"| Redis[("Redis 7")]
    Modules -->|"Enqueue Jobs"| Queue["BullMQ Queues"]

    Queue --> Worker["BullMQ Worker"]
    Worker --> PG
    Worker --> Redis
    Worker --> Mail["SMTP / Mailpit"]
```

### Payment & Stock Reservation Sequence

```mermaid
sequenceDiagram
    autonumber
    actor Customer
    participant API as CommerceX API
    participant DB as PostgreSQL
    participant Queue as BullMQ
    participant GW as Paystack / Flutterwave

    Customer->>API: POST /api/v1/orders/checkout (Idempotency-Key)
    API->>DB: Lock variants FOR UPDATE, reserve stock, create PENDING_PAYMENT Order
    API->>Queue: Schedule 15m reservation expiry job
    API-->>Customer: 201 Created

    Customer->>API: POST /api/v1/payments/initialize (Idempotency-Key)
    API->>GW: Initialize transaction
    API-->>Customer: 200 OK (authorizationUrl, reference)

    GW->>API: POST /api/v1/webhooks/paystack (HMAC-SHA512)
    API->>DB: Persist WebhookEvent (deduplicated)
    API->>Queue: Enqueue process-payment-webhook
    Queue->>DB: Confirm payment, consume stock reservation, Order -> CONFIRMED
```

---

## Core Modules & Enterprise Features

1. **Authentication & RBAC (`/api/v1/auth`, `/api/v1/users`)**: Registration, login, JWT access + refresh token rotation with reuse detection, Redis access-token revocation, email verification, password reset, and `ADMIN` / `SELLER` / `CUSTOMER` permissions.
2. **Product Catalog (`/api/v1/categories`, `/api/v1/products`)**: Hierarchical categories, multi-attribute product variants (`size`, `color`), images, verified-purchase reviews with aggregate ratings, search/filtering/sorting, and version-keyed Redis caching (`X-Cache: HIT | MISS`).
3. **Shopping Cart (`/api/v1/cart`)**: Persistent PostgreSQL carts, real-time stock checks, and percentage/fixed discount code engine.
4. **Order Management (`/api/v1/orders`)**: Idempotent checkout, deterministic state machine (`PENDING_PAYMENT -> CONFIRMED -> PROCESSING -> SHIPPED -> DELIVERED / CANCELLED / REFUNDED`), order history, cancellation, and admin refunds.
5. **Payment Integration (`/api/v1/payments`, `/api/v1/webhooks`)**: Gateway adapter for **Paystack** & **Flutterwave**, HMAC-SHA512 / `verif-hash` signature verification, webhook event deduplication, and PostgreSQL partial unique index preventing duplicate successful payments.
6. **Inventory Management (`/api/v1/inventory`)**: Pessimistic `SELECT ... FOR UPDATE` row locking ordered by `variantId` to prevent deadlocks and overselling, TTL stock reservations with BullMQ auto-release, and low-stock notifications.
7. **Shipping & Delivery (`/api/v1/shipping`)**: Saved addresses, weight/zone/method (`STANDARD`, `EXPRESS`, `SAME_DAY`) fee calculator, carrier tracking numbers, and timeline events.
8. **Admin Management (`/api/v1/admin`)**: User management, order oversight, sales & revenue analytics, inventory health monitoring, and immutable `AuditLog` querying.

---

## Quick Start with Docker

```bash
cp .env.example .env
docker compose up --build -d
```

Services started:
- **API**: `http://localhost:4000`
- **Swagger UI**: `http://localhost:4000/api/docs`
- **OpenAPI JSON**: `http://localhost:4000/api/docs.json`
- **Mailpit UI** (local email testing): `http://localhost:8025`

Seed demo accounts and catalog:
```bash
docker compose exec api npx prisma db push
docker compose exec api npm run prisma:seed
```

---

## Local Development (Without Docker for API)

```bash
npm install
npx prisma generate
npx prisma db push
psql "$DATABASE_URL" -f prisma/sql/enterprise_constraints.sql
npm run prisma:seed

# Terminal 1: API
npm run dev

# Terminal 2: BullMQ Background Worker
npm run dev:worker
```

---

## Testing & Reports

```bash
npm test                # Run Jest unit & integration suites
npm run test:coverage   # Generate coverage + JUnit + HTML reports in ./coverage and ./reports
npm run test:e2e        # Run live-stack concurrency & webhook E2E tests (requires Docker Postgres + Redis)
npm run lint            # ESLint check
npm run typecheck       # TypeScript strict check
npm run docs:export     # Export OpenAPI 3.1 JSON to docs/openapi.json
```

One-command Docker + E2E verification (Windows PowerShell):
```powershell
./scripts/verify-docker.ps1
```

---

## Cloud Deployment

- **Render**: Deploy directly with [render.yaml](render.yaml) (provisions `commercex-api`, `commercex-worker`, managed PostgreSQL, and managed Redis).
- **Railway**: Deploy using [railway.toml](railway.toml) and `Dockerfile` with managed PostgreSQL and Redis plugins.

---

## Additional Documentation

- [Database ER Diagram & Constraints](docs/erd.md)
- [Authentication & RBAC Examples](docs/auth-examples.md)
- [Postman Collection & Environment](docs/postman/CommerceX.postman_collection.json)
- [Demo Video Walkthrough Script](docs/demo-script.md)
- [CI/CD Pipeline](.github/workflows/ci-cd.yml)
