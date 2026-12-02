import request from 'supertest';
import jwt from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { prisma } from '../../src/config/prisma';
import { getRedisClient } from '../../src/config/redis';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    $queryRaw: jest.fn(),
    category: { findMany: jest.fn() },
    product: { count: jest.fn(), findMany: jest.fn() },
    idempotencyKey: { findUnique: jest.fn(), upsert: jest.fn() },
    auditLog: { create: jest.fn() },
  },
}));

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

describe('API HTTP Integration (Health, Swagger, RBAC, Cache, Idempotency)', () => {
  const app = createApp();

  function signToken(role: UserRole, id = 'user-1') {
    return jwt.sign(
      { sub: id, email: `${role.toLowerCase()}@commercex.dev`, role, jti: `jti-${id}` },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );
  }

  it('GET /health returns 200 and version/request-id headers', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.headers['x-api-version']).toBe('v1');
    expect(res.headers['x-request-id']).toBeDefined();
  });

  it('GET /ready returns 200 when postgres and redis are reachable', async () => {
    (prisma.$queryRaw as jest.Mock).mockResolvedValueOnce([{ '?column?': 1 }]);
    const res = await request(app).get('/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
  });

  it('GET /api/docs.json returns OpenAPI 3.1 specification', async () => {
    const res = await request(app).get('/api/docs.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.1.0');
    expect(res.body.paths['/api/v1/orders/checkout']).toBeDefined();
  });

  it('enforces RBAC on admin endpoints (401 unauthenticated, 403 customer)', async () => {
    const unauth = await request(app).get('/api/v1/admin/analytics/sales');
    expect(unauth.status).toBe(401);

    const customerToken = signToken(UserRole.CUSTOMER);
    const forbidden = await request(app)
      .get('/api/v1/admin/analytics/sales')
      .set('Authorization', `Bearer ${customerToken}`);
    expect(forbidden.status).toBe(403);
  });

  it('serves cached categories on subsequent GET requests (MISS -> HIT)', async () => {
    (prisma.category.findMany as jest.Mock).mockResolvedValueOnce([
      { id: 'cat-1', name: 'Electronics', slug: 'electronics', children: [], _count: { products: 2 } },
    ]);

    const first = await request(app).get('/api/v1/categories');
    expect(first.status).toBe(200);
    expect(first.headers['x-cache']).toBe('MISS');

    const second = await request(app).get('/api/v1/categories');
    expect(second.status).toBe(200);
    expect(second.headers['x-cache']).toBe('HIT');
    expect(prisma.category.findMany).toHaveBeenCalledTimes(1);
  });

  it('replays cached response when Idempotency-Key matches previous checkout', async () => {
    const token = signToken(UserRole.CUSTOMER, 'cust-1');
    const cachedOrder = { success: true, data: { id: 'ord-1', orderNumber: 'CMX-1001' } };

    (prisma.idempotencyKey.findUnique as jest.Mock).mockResolvedValueOnce({
      key: 'idem-abc-123',
      userId: 'cust-1',
      route: 'POST:/api/v1/orders/checkout',
      requestHash: expect.any(String),
      responseStatus: 201,
      responseBody: cachedOrder,
      expiresAt: new Date(Date.now() + 60_000),
    });

    // Compute exact hash matching middleware
    const { sha256 } = await import('../../src/common/utils/crypto');
    const payload = {
      shippingAddressId: '11111111-1111-1111-1111-111111111111',
      deliveryMethod: 'STANDARD',
    };
    (prisma.idempotencyKey.findUnique as jest.Mock).mockReset();
    (prisma.idempotencyKey.findUnique as jest.Mock).mockResolvedValueOnce({
      key: 'idem-abc-123',
      userId: 'cust-1',
      route: 'POST:/api/v1/orders/checkout',
      requestHash: sha256(JSON.stringify(payload)),
      responseStatus: 201,
      responseBody: cachedOrder,
      expiresAt: new Date(Date.now() + 60_000),
    });

    const res = await request(app)
      .post('/api/v1/orders/checkout')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'idem-abc-123')
      .send(payload);

    expect(res.status).toBe(201);
    expect(res.headers['idempotent-replayed']).toBe('true');
    expect(res.body.data.orderNumber).toBe('CMX-1001');
  });

  it('rejects checkout without Idempotency-Key header', async () => {
    const token = signToken(UserRole.CUSTOMER, 'cust-1');
    const res = await request(app)
      .post('/api/v1/orders/checkout')
      .set('Authorization', `Bearer ${token}`)
      .send({ shippingAddressId: '11111111-1111-1111-1111-111111111111' });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
    expect(getRedisClient()).toBeDefined();
  });
});
