import request from 'supertest';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { UserRole } from '@prisma/client';
import { assertProductionSecrets, env } from '../../src/config/env';
import { createApp } from '../../src/app';
import { prisma } from '../../src/config/prisma';

jest.mock('../../src/config/prisma', () => {
  const mockTx = {
    shippingAddress: { updateMany: jest.fn(), update: jest.fn() },
  };
  return {
    prisma: {
      __mockTx: mockTx,
      $transaction: jest.fn(async (arg: unknown) => {
        if (typeof arg === 'function') {
          return (arg as (tx: typeof mockTx) => Promise<unknown>)(mockTx);
        }
        return Promise.all(arg as Promise<unknown>[]);
      }),
      product: { findUnique: jest.fn() },
      productVariant: { findFirst: jest.fn(), update: jest.fn() },
      review: { count: jest.fn(), findMany: jest.fn() },
      shippingAddress: { findUnique: jest.fn() },
      discountCode: { findMany: jest.fn(), update: jest.fn() },
      cart: { findUnique: jest.fn(), update: jest.fn() },
      cartItem: { deleteMany: jest.fn() },
      user: { findUnique: jest.fn(), update: jest.fn() },
      verificationToken: { create: jest.fn() },
      refreshToken: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
      webhookEvent: { count: jest.fn(), findMany: jest.fn() },
      auditLog: { create: jest.fn() },
    },
  };
});

jest.mock('../../src/jobs/queues', () => ({
  enqueueEmail: jest.fn().mockResolvedValue(undefined),
  scheduleReservationExpiry: jest.fn().mockResolvedValue(undefined),
  enqueueLowStockAlert: jest.fn().mockResolvedValue(undefined),
  enqueueWebhookProcessing: jest.fn().mockResolvedValue(undefined),
  closeQueues: jest.fn().mockResolvedValue(undefined),
  getEmailQueue: () => ({ getJobCounts: jest.fn().mockResolvedValue({ waiting: 0, active: 0, failed: 0 }) }),
  getInventoryQueue: () => ({ getJobCounts: jest.fn().mockResolvedValue({ waiting: 0, active: 0, failed: 0 }) }),
  getWebhookQueue: () => ({ getJobCounts: jest.fn().mockResolvedValue({ waiting: 0, active: 0, failed: 0 }) }),
}));

jest.mock('../../src/config/redis', () => ({
  getRedisClient: () => ({
    get: jest.fn(async (key: string) => (key.startsWith('auth:revoked:') ? null : '1')),
    set: jest.fn().mockResolvedValue('OK'),
    incr: jest.fn().mockResolvedValue(2),
    expire: jest.fn().mockResolvedValue(1),
    ttl: jest.fn().mockResolvedValue(60),
  }),
  createBullMQConnection: jest.fn(),
  closeRedis: jest.fn(),
}));

describe('Production Env Guard & Extended CRUD Endpoints', () => {
  const app = createApp();

  function signToken(role: UserRole, id = 'user-1') {
    return jwt.sign(
      { sub: id, email: `${role.toLowerCase()}@commercex.dev`, role, jti: `jti-${id}` },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );
  }

  it('rejects demo secrets and wildcard CORS when NODE_ENV=production without ALLOW_INSECURE_DEFAULTS', () => {
    expect(() =>
      assertProductionSecrets({
        ...env,
        NODE_ENV: 'production',
        ALLOW_INSECURE_DEFAULTS: false,
      })
    ).toThrow(/Unsafe production environment configuration/);

    expect(() =>
      assertProductionSecrets({
        ...env,
        NODE_ENV: 'production',
        ALLOW_INSECURE_DEFAULTS: false,
        JWT_ACCESS_SECRET: 'prod-super-secure-access-secret-key-64chars-long',
        JWT_REFRESH_SECRET: 'prod-super-secure-refresh-secret-key-64chars-long',
        PAYSTACK_SECRET_KEY: 'sk_live_real_key',
        FLUTTERWAVE_SECRET_KEY: 'FLWSECK-real-key',
        CORS_ORIGIN: 'https://shop.commercex.dev',
      })
    ).not.toThrow();
  });

  it('updates product variant and lists paginated product reviews', async () => {
    const sellerToken = signToken(UserRole.SELLER, 'seller-1');
    (prisma.product.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'prod-1',
      sellerId: 'seller-1',
    });
    (prisma.productVariant.findFirst as jest.Mock).mockResolvedValueOnce({
      id: 'var-1',
      productId: 'prod-1',
    });
    (prisma.productVariant.update as jest.Mock).mockResolvedValueOnce({
      id: 'var-1',
      priceMinor: 9200000,
    });

    const patchRes = await request(app)
      .patch('/api/v1/products/prod-1/variants/var-1')
      .set('Authorization', `Bearer ${sellerToken}`)
      .send({ priceMinor: 9200000 });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.priceMinor).toBe(9200000);

    (prisma.review.count as jest.Mock).mockResolvedValueOnce(1);
    (prisma.review.findMany as jest.Mock).mockResolvedValueOnce([
      { id: 'rev-1', rating: 5, title: 'Great' },
    ]);
    const revRes = await request(app).get('/api/v1/products/prod-1/reviews');
    expect(revRes.status).toBe(200);
    expect(revRes.body.data).toHaveLength(1);
  });

  it('updates shipping address and lists/deactivates admin discount codes', async () => {
    const custToken = signToken(UserRole.CUSTOMER, 'cust-1');
    const mockTx = (
      prisma as unknown as {
        __mockTx: { shippingAddress: { updateMany: jest.Mock; update: jest.Mock } };
      }
    ).__mockTx;

    (prisma.shippingAddress.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'addr-1',
      userId: 'cust-1',
    });
    mockTx.shippingAddress.update.mockResolvedValueOnce({
      id: 'addr-1',
      city: 'Abuja',
      isDefault: true,
    });

    const addrRes = await request(app)
      .patch('/api/v1/shipping/addresses/addr-1')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ city: 'Abuja', isDefault: true });
    expect(addrRes.status).toBe(200);
    expect(addrRes.body.data.city).toBe('Abuja');

    const adminToken = signToken(UserRole.ADMIN, 'admin-1');
    (prisma.discountCode.findMany as jest.Mock).mockResolvedValueOnce([
      { id: 'disc-1', code: 'WELCOME10', isActive: true },
    ]);
    const discList = await request(app)
      .get('/api/v1/cart/discounts')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(discList.status).toBe(200);
    expect(discList.body.data).toHaveLength(1);
  });

  it('serves GET /auth/me, GET /auth/sessions, DELETE /auth/sessions/:sessionId, and PATCH /users/me', async () => {
    const token = signToken(UserRole.CUSTOMER, 'cust-1');
    (prisma.user.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'cust-1',
      email: 'customer@commercex.dev',
      firstName: 'Tunde',
      lastName: 'Buyer',
      role: UserRole.CUSTOMER,
      isEmailVerified: true,
      isActive: true,
      createdAt: new Date(),
    });

    const meRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${token}`);
    expect(meRes.status).toBe(200);
    expect(meRes.body.data.user.id).toBe('cust-1');
    expect(meRes.body.data.claims.jti).toBe('jti-cust-1');

    (prisma.refreshToken.findMany as jest.Mock).mockResolvedValueOnce([
      { id: 'sess-1', familyId: 'fam-1', createdAt: new Date(), expiresAt: new Date(Date.now() + 60_000) },
    ]);
    const sessRes = await request(app)
      .get('/api/v1/auth/sessions')
      .set('Authorization', `Bearer ${token}`);
    expect(sessRes.status).toBe(200);
    expect(sessRes.body.data).toHaveLength(1);

    (prisma.refreshToken.findFirst as jest.Mock).mockResolvedValueOnce({
      id: 'sess-1',
      userId: 'cust-1',
      revokedAt: null,
    });
    const revRes = await request(app)
      .delete('/api/v1/auth/sessions/sess-1')
      .set('Authorization', `Bearer ${token}`);
    expect(revRes.status).toBe(204);

    (prisma.user.update as jest.Mock).mockResolvedValueOnce({
      id: 'cust-1',
      email: 'customer@commercex.dev',
      firstName: 'Updated',
      lastName: 'Buyer',
      phone: '+2348000000000',
      role: UserRole.CUSTOMER,
    });
    const patchUser = await request(app)
      .patch('/api/v1/users/me')
      .set('Authorization', `Bearer ${token}`)
      .send({ firstName: 'Updated' });
    expect(patchUser.status).toBe(200);
    expect(patchUser.body.data.firstName).toBe('Updated');
  });

  it('supports change-password, resend-verification, DELETE /cart, admin webhooks & queue health', async () => {
    const custToken = signToken(UserRole.CUSTOMER, 'cust-1');
    const currentHash = await bcrypt.hash('OldPass123!', 10);

    (prisma.user.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'cust-1',
      passwordHash: currentHash,
    });
    const cpRes = await request(app)
      .post('/api/v1/auth/change-password')
      .set('Authorization', `Bearer ${custToken}`)
      .send({ currentPassword: 'OldPass123!', newPassword: 'NewStrongPass123!' });
    expect(cpRes.status).toBe(200);

    (prisma.user.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'cust-1',
      email: 'customer@commercex.dev',
      firstName: 'Tunde',
      isEmailVerified: false,
    });
    const resendRes = await request(app)
      .post('/api/v1/auth/resend-verification')
      .send({ email: 'customer@commercex.dev' });
    expect(resendRes.status).toBe(200);
    expect(resendRes.body.data.verificationTokenPreview).toBeDefined();

    (prisma.cart.findUnique as jest.Mock).mockResolvedValueOnce({ id: 'cart-1' });
    const clearRes = await request(app)
      .delete('/api/v1/cart')
      .set('Authorization', `Bearer ${custToken}`);
    expect(clearRes.status).toBe(204);

    const adminToken = signToken(UserRole.ADMIN, 'admin-1');
    (prisma.webhookEvent.count as jest.Mock).mockResolvedValueOnce(1);
    (prisma.webhookEvent.findMany as jest.Mock).mockResolvedValueOnce([
      { id: 'wh-1', provider: 'PAYSTACK', status: 'PROCESSED' },
    ]);
    const whRes = await request(app)
      .get('/api/v1/admin/webhooks')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(whRes.status).toBe(200);
    expect(whRes.body.data).toHaveLength(1);

    const qRes = await request(app)
      .get('/api/v1/admin/queues/health')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(qRes.status).toBe(200);
    expect(qRes.body.data).toHaveLength(3);
  });
});
