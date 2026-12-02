import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { OrderStatus, PaymentProvider, PaymentStatus, UserRole } from '@prisma/client';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { prisma } from '../../src/config/prisma';
import { hmacSha512 } from '../../src/common/utils/crypto';

jest.mock('../../src/config/prisma', () => {
  const mockTx = {
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
    inventoryReservation: { create: jest.fn(), findMany: jest.fn(), updateMany: jest.fn() },
    order: { update: jest.fn(), findUnique: jest.fn() },
    payment: { findFirst: jest.fn(), update: jest.fn() },
    shippingAddress: { updateMany: jest.fn(), create: jest.fn() },
    review: { create: jest.fn(), aggregate: jest.fn() },
    product: { update: jest.fn() },
    verificationToken: { update: jest.fn() },
    user: { update: jest.fn() },
    refreshToken: { updateMany: jest.fn() },
  };
  return {
    prisma: {
      $queryRaw: jest.fn(),
      $transaction: jest.fn(async (arg: unknown) => {
        if (typeof arg === 'function') {
          return (arg as (tx: typeof mockTx) => Promise<unknown>)(mockTx);
        }
        return Promise.all(arg as Promise<unknown>[]);
      }),
      __mockTx: mockTx,
      user: { findUnique: jest.fn(), findUniqueOrThrow: jest.fn(), create: jest.fn(), update: jest.fn(), count: jest.fn(), findMany: jest.fn() },
      refreshToken: { create: jest.fn(), findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
      verificationToken: { create: jest.fn(), findUnique: jest.fn() },
      category: { findMany: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), create: jest.fn() },
      product: { count: jest.fn(), findMany: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
      productVariant: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
      cart: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
      cartItem: { update: jest.fn(), create: jest.fn(), delete: jest.fn() },
      discountCode: { findUnique: jest.fn(), create: jest.fn() },
      shippingAddress: { findMany: jest.fn(), findUnique: jest.fn(), delete: jest.fn() },
      order: { count: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn(), groupBy: jest.fn(), aggregate: jest.fn() },
      orderItem: { findFirst: jest.fn(), groupBy: jest.fn() },
      payment: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn(), findMany: jest.fn(), groupBy: jest.fn(), aggregate: jest.fn() },
      webhookEvent: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
      inventoryReservation: { findMany: jest.fn() },
      idempotencyKey: { findUnique: jest.fn(), upsert: jest.fn() },
      auditLog: { create: jest.fn(), count: jest.fn(), findMany: jest.fn() },
    },
  };
});

jest.mock('../../src/config/redis', () => {
  const store = new Map<string, string>();
  const mockRedis = {
    ping: jest.fn().mockResolvedValue('PONG'),
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string) => {
      store.set(k, v);
      return 'OK';
    }),
    incr: jest.fn(async (k: string) => {
      const next = Number(store.get(k) ?? '0') + 1;
      store.set(k, String(next));
      return next;
    }),
    expire: jest.fn().mockResolvedValue(1),
    ttl: jest.fn().mockResolvedValue(60),
    del: jest.fn(async (k: string) => (store.delete(k) ? 1 : 0)),
    quit: jest.fn().mockResolvedValue('OK'),
  };
  return {
    getRedisClient: () => mockRedis,
    createBullMQConnection: () => mockRedis,
    closeRedis: jest.fn().mockResolvedValue(undefined),
  };
});

describe('CommerceX Full Module Coverage Suite', () => {
  const app = createApp();

  function signToken(role: UserRole, id = '11111111-1111-1111-1111-111111111111') {
    return jwt.sign(
      { sub: id, email: `${role.toLowerCase()}@commercex.dev`, role, jti: `jti-${role}-${id}` },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );
  }

  it('registers, logs in, and detects refresh token reuse', async () => {
    const passwordHash = await bcrypt.hash('Password123!', 10);
    (prisma.user.findUnique as jest.Mock).mockResolvedValueOnce(null);
    (prisma.user.create as jest.Mock).mockResolvedValueOnce({
      id: 'user-new',
      email: 'new@commercex.dev',
      firstName: 'New',
      lastName: 'User',
      role: UserRole.CUSTOMER,
      isEmailVerified: false,
      createdAt: new Date(),
    });

    const reg = await request(app).post('/api/v1/auth/register').send({
      email: 'new@commercex.dev',
      password: 'Password123!',
      firstName: 'New',
      lastName: 'User',
    });
    expect(reg.status).toBe(201);
    expect(reg.body.data.accessToken).toBeDefined();

    (prisma.user.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'user-new',
      email: 'new@commercex.dev',
      passwordHash,
      firstName: 'New',
      lastName: 'User',
      role: UserRole.CUSTOMER,
      isEmailVerified: true,
      isActive: true,
    });
    const login = await request(app).post('/api/v1/auth/login').send({
      email: 'new@commercex.dev',
      password: 'Password123!',
    });
    expect(login.status).toBe(200);

    // Simulate replayed rotated refresh token -> revokes entire family
    (prisma.refreshToken.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'rt-1',
      familyId: 'fam-1',
      revokedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      user: { id: 'user-new', email: 'new@commercex.dev', role: UserRole.CUSTOMER, isActive: true },
    });
    const replay = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: 'replayed-refresh-token-value' });
    expect(replay.status).toBe(401);
    expect(prisma.refreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { familyId: 'fam-1', revokedAt: null } })
    );
  });

  it('lists and searches products, and enforces seller ownership on product mutation', async () => {
    (prisma.product.count as jest.Mock).mockResolvedValueOnce(1);
    (prisma.product.findMany as jest.Mock).mockResolvedValueOnce([
      {
        id: 'prod-1',
        name: 'Studio Headphones',
        slug: 'studio-headphones',
        variants: [{ id: 'var-1', priceMinor: 8500000 }],
        images: [],
        category: { id: 'cat-1', name: 'Audio', slug: 'audio' },
      },
    ]);

    const listRes = await request(app).get('/api/v1/products?q=Studio&sort=price_asc');
    expect(listRes.status).toBe(200);
    expect(listRes.body.data).toHaveLength(1);

    const sellerToken = signToken(UserRole.SELLER, 'seller-2');
    (prisma.product.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'prod-1',
      sellerId: 'seller-1',
    });

    const patchRes = await request(app)
      .patch('/api/v1/products/prod-1')
      .set('Authorization', `Bearer ${sellerToken}`)
      .send({ name: 'Hijacked Name' });
    expect(patchRes.status).toBe(403);
  });

  it('validates cart item addition against available stock', async () => {
    const token = signToken(UserRole.CUSTOMER);
    (prisma.productVariant.findUnique as jest.Mock).mockResolvedValueOnce({
      id: '22222222-2222-2222-2222-222222222222',
      sku: 'CX-LOW-1',
      stockQuantity: 3,
      reservedQuantity: 2,
      isActive: true,
      product: { isActive: true },
    });
    (prisma.cart.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'cart-1',
      userId: '11111111-1111-1111-1111-111111111111',
      discountCode: null,
      items: [],
    });

    const res = await request(app)
      .post('/api/v1/cart/items')
      .set('Authorization', `Bearer ${token}`)
      .send({ variantId: '22222222-2222-2222-2222-222222222222', quantity: 5 });

    expect(res.status).toBe(409);
  });

  it('prevents duplicate payment initialization on already-paid orders and deduplicates webhooks', async () => {
    const token = signToken(UserRole.CUSTOMER, 'cust-1');
    (prisma.idempotencyKey.findUnique as jest.Mock).mockResolvedValue(null);

    (prisma.order.findUnique as jest.Mock).mockResolvedValueOnce({
      id: '33333333-3333-3333-3333-333333333333',
      userId: 'cust-1',
      status: OrderStatus.PENDING_PAYMENT,
      totalMinor: 500000,
      currency: 'NGN',
      payments: [{ id: 'p-1', status: PaymentStatus.SUCCESS }],
    });

    const dupPay = await request(app)
      .post('/api/v1/payments/initialize')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'pay-key-1')
      .send({ orderId: '33333333-3333-3333-3333-333333333333', provider: PaymentProvider.PAYSTACK });
    expect(dupPay.status).toBe(409);

    // Deduplicated webhook event
    const body = JSON.stringify({ event: 'charge.success', data: { id: 999, reference: 'PAY-1', amount: 500000 } });
    const sig = hmacSha512(body, env.PAYSTACK_SECRET_KEY);
    (prisma.webhookEvent.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'wh-1',
      eventId: 'PAYSTACK:charge.success:999',
    });

    const whRes = await request(app)
      .post('/api/v1/webhooks/paystack')
      .set('Content-Type', 'application/json')
      .set('x-paystack-signature', sig)
      .send(body);
    expect(whRes.status).toBe(200);
    expect(whRes.body.deduplicated).toBe(true);
  });

  it('calculates shipping quotes and serves admin sales & revenue analytics', async () => {
    const quote = await request(app).post('/api/v1/shipping/quote').send({
      method: 'EXPRESS',
      totalWeightGrams: 1800,
      state: 'Lagos',
    });
    expect(quote.status).toBe(200);
    expect(quote.body.data.feeMinor).toBe(600000);

    const adminToken = signToken(UserRole.ADMIN, 'admin-1');
    (prisma.order.groupBy as jest.Mock).mockResolvedValueOnce([]);
    (prisma.order.aggregate as jest.Mock).mockResolvedValueOnce({
      _count: { id: 4 },
      _sum: { totalMinor: 2500000 },
      _avg: { totalMinor: 625000 },
    });
    (prisma.orderItem.groupBy as jest.Mock).mockResolvedValueOnce([]);

    const sales = await request(app)
      .get('/api/v1/admin/analytics/sales')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(sales.status).toBe(200);
    expect(sales.body.data.grossRevenueMinor).toBe(2500000);
  });
});
