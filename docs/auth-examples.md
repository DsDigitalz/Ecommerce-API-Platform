# CommerceX Authentication & RBAC Examples

## 1. Register a Customer
```bash
curl -X POST http://localhost:4000/api/v1/auth/register \
  -H "Content-Type: application/json" \
  -d '{
    "email": "ada@example.com",
    "password": "StrongPassword123!",
    "firstName": "Ada",
    "lastName": "Okafor",
    "role": "CUSTOMER"
  }'
```

## 2. Login (Seeded Accounts)
Seeded credentials after `npm run prisma:seed`:
- **Admin**: `admin@commercex.dev` / `Password123!`
- **Seller**: `seller@commercex.dev` / `Password123!`
- **Customer**: `customer@commercex.dev` / `Password123!`

```bash
curl -X POST http://localhost:4000/api/v1/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"customer@commercex.dev","password":"Password123!"}'
```

## 3. Refresh Token Rotation (with Reuse Detection)
```bash
curl -X POST http://localhost:4000/api/v1/auth/refresh \
  -H "Content-Type: application/json" \
  -d '{"refreshToken":"<REFRESH_TOKEN>"}'
```
Replaying a previously rotated `refreshToken` triggers automatic revocation of the entire token family (`401 Unauthorized`).

## 4. Role-Based Access Control Matrix

| Endpoint Group | `CUSTOMER` | `SELLER` | `ADMIN` |
| :--- | :---: | :---: | :---: |
| `GET /products`, `GET /categories` | Public | Public | Public |
| `POST /products`, `PATCH /products/:id` | 403 | Own products | All products |
| `POST /cart/*`, `POST /orders/checkout` | Allowed | Allowed | Allowed |
| `PATCH /inventory/variants/:id/stock` | 403 | Allowed | Allowed |
| `POST /orders/:id/refund` | 403 | 403 | Allowed |
| `GET /admin/analytics/*`, `GET /admin/audit-logs` | 403 | 403 | Allowed |
