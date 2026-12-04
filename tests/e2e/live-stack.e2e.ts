import request from 'supertest';
import { PrismaClient } from '@prisma/client';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { prisma as appPrisma } from '../../src/config/prisma';
import { closeRedis } from '../../src/config/redis';
import { closeQueues } from '../../src/jobs/queues';
import { hmacSha512 } from '../../src/common/utils/crypto';

/**
 * Live-stack E2E tests designed to run against Docker PostgreSQL + Redis
 * via `npm run test:e2e` (after `prisma db push` and `enterprise_constraints.sql`).
 */
describe('CommerceX Live Stack E2E', () => {
  const app = createApp();
  const prisma = new PrismaClient();

  afterAll(async () => {
    await closeQueues();
    await closeRedis();
    await appPrisma.$disconnect();
    await prisma.$disconnect();
  });

  it('prevents concurrent overselling and confirms order via signed Paystack webhook', async () => {
    const uniqueSuffix = Date.now().toString(36);
    const sellerEmail = `seller.${uniqueSuffix}@commercex.dev`;

    const sellerReg = await request(app).post('/api/v1/auth/register').send({
      email: sellerEmail,
      password: 'Password123!',
      firstName: 'Live',
      lastName: 'Seller',
      role: 'SELLER',
    });
    expect(sellerReg.status).toBe(201);
    const sellerToken = sellerReg.body.data.accessToken as string;

    const category = await prisma.category.upsert({
      where: { slug: `e2e-cat-${uniqueSuffix}` },
      update: {},
      create: { name: `E2E Cat ${uniqueSuffix}`, slug: `e2e-cat-${uniqueSuffix}` },
    });

    const prodRes = await request(app)
      .post('/api/v1/products')
      .set('Authorization', `Bearer ${sellerToken}`)
      .send({
        categoryId: category.id,
        name: `Limited Drop ${uniqueSuffix}`,
        description: 'Limited edition drop for concurrency testing',
        variants: [
          {
            sku: `SKU-${uniqueSuffix}`,
            name: 'Standard',
            attributes: { edition: 'Limited' },
            priceMinor: 500000,
            weightGrams: 400,
            stockQuantity: 3,
            lowStockThreshold: 1,
          },
        ],
      });
    expect(prodRes.status).toBe(201);
    const variantId = prodRes.body.data.variants[0].id as string;

    // Create 6 independent customers each attempting to buy 1 unit concurrently (stock = 3)
    const buyers = await Promise.all(
      Array.from({ length: 6 }).map(async (_, idx) => {
        const reg = await request(app).post('/api/v1/auth/register').send({
          email: `buyer.${uniqueSuffix}.${idx}@commercex.dev`,
          password: 'Password123!',
          firstName: `Buyer${idx}`,
          lastName: 'Test',
          role: 'CUSTOMER',
        });
        const token = reg.body.data.accessToken as string;
        const addr = await request(app)
          .post('/api/v1/shipping/addresses')
          .set('Authorization', `Bearer ${token}`)
          .send({
            fullName: `Buyer ${idx}`,
            phone: '+2348000000000',
            addressLine1: '10 Victoria Island',
            city: 'Lagos',
            state: 'Lagos',
            country: 'NG',
          });
        await request(app)
          .post('/api/v1/cart/items')
          .set('Authorization', `Bearer ${token}`)
          .send({ variantId, quantity: 1 });

        return { token, addressId: addr.body.data.id as string, idx };
      })
    );

    const checkoutResponses = await Promise.all(
      buyers.map((b) =>
        request(app)
          .post('/api/v1/orders/checkout')
          .set('Authorization', `Bearer ${b.token}`)
          .set('Idempotency-Key', `e2e-checkout-${uniqueSuffix}-${b.idx}`)
          .send({ shippingAddressId: b.addressId, deliveryMethod: 'STANDARD' })
      )
    );

    const successes = checkoutResponses.filter((r) => r.status === 201);
    const conflicts = checkoutResponses.filter((r) => r.status === 409);

    expect(successes).toHaveLength(3);
    expect(conflicts).toHaveLength(3);

    // Verify Idempotent replay on the first successful buyer
    const firstWinnerIdx = checkoutResponses.findIndex((r) => r.status === 201);
    const winner = buyers[firstWinnerIdx];
    const replay = await request(app)
      .post('/api/v1/orders/checkout')
      .set('Authorization', `Bearer ${winner.token}`)
      .set('Idempotency-Key', `e2e-checkout-${uniqueSuffix}-${winner.idx}`)
      .send({ shippingAddressId: winner.addressId, deliveryMethod: 'STANDARD' });

    expect(replay.status).toBe(201);
    expect(replay.headers['idempotent-replayed']).toBe('true');

    // Initialize Paystack payment & confirm via signed webhook
    const orderId = successes[0].body.data.id as string;
    const totalMinor = successes[0].body.data.totalMinor as number;

    const initPay = await request(app)
      .post('/api/v1/payments/initialize')
      .set('Authorization', `Bearer ${winner.token}`)
      .set('Idempotency-Key', `e2e-pay-${uniqueSuffix}`)
      .send({ orderId, provider: 'PAYSTACK' });
    expect(initPay.status).toBe(200);
    const reference = initPay.body.data.payment.reference as string;

    const webhookPayload = JSON.stringify({
      event: 'charge.success',
      data: { id: Number(Date.now()), reference, amount: totalMinor },
    });
    const sig = hmacSha512(webhookPayload, env.PAYSTACK_SECRET_KEY);

    const webhookRes = await request(app)
      .post('/api/v1/webhooks/paystack')
      .set('Content-Type', 'application/json')
      .set('x-paystack-signature', sig)
      .send(webhookPayload);
    expect(webhookRes.status).toBe(200);

    const updatedOrder = await prisma.order.findUnique({ where: { id: orderId } });
    expect(updatedOrder?.status).toBe('CONFIRMED');
  });
});
