# CommerceX Demonstration Video Script (3–4 Minutes)

1. **0:00 – 0:30 | Architecture & Docker Startup**
   - Show `docker compose up -d` starting PostgreSQL, Redis, Mailpit, API, and BullMQ Worker.
   - Hit `GET /health` and `GET /ready`, showing `X-Request-Id` and `X-API-Version: v1`.
2. **0:30 – 1:15 | Swagger Docs & RBAC**
   - Open `http://localhost:4000/api/docs` to walk through the OpenAPI 3.1 endpoints.
   - Authenticate as `customer@commercex.dev` and demonstrate `403 Forbidden` on `/api/v1/admin/analytics/sales`.
3. **1:15 – 2:00 | Catalog Caching & Cart**
   - Call `GET /api/v1/products` twice, highlighting `X-Cache: MISS` -> `X-Cache: HIT`.
   - Add item to cart and apply `WELCOME10` promo code.
4. **2:00 – 3:00 | Idempotent Checkout & Paystack Webhook**
   - Run `POST /api/v1/orders/checkout` with an `Idempotency-Key` twice, showing `Idempotent-Replayed: true`.
   - Initialize payment (`POST /api/v1/payments/initialize`) and simulate signed Paystack `charge.success` webhook.
   - Verify stock was decremented and order transitioned to `CONFIRMED`.
5. **3:00 – 3:45 | Admin Analytics, Audit Logs & Test Report**
   - Login as `admin@commercex.dev`, query `/api/v1/admin/analytics/sales` and `/api/v1/admin/audit-logs`.
   - Show `npm run test:coverage` output and generated `reports/test-report.html`.
