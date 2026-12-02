import request from 'supertest';
import jwt from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import { createApp } from '../../src/app';
import { env } from '../../src/config/env';
import { reserveInventoryInTx } from '../../src/modules/inventory/inventory.service';
import { prisma } from '../../src/config/prisma';
import { ConflictError } from '../../src/common/errors/AppError';

jest.mock('../../src/config/prisma', () => ({
  prisma: {
    idempotencyKey: { findUnique: jest.fn(), upsert: jest.fn() },
    auditLog: { create: jest.fn() },
  },
}));

jest.mock('../../src/config/redis', () => {
  const locks = new Set<string>();
  const store = new Map<string, string>();
  const mockRedis = {
    get: jest.fn(async (k: string) => store.get(k) ?? null),
    set: jest.fn(async (k: string, v: string, ...args: unknown[]) => {
      if (args.includes('NX')) {
        if (locks.has(k)) return null;
        locks.add(k);
        return 'OK';
      }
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
    del: jest.fn(async (k: string) => {
      locks.delete(k);
      return 1;
    }),
    quit: jest.fn().mockResolvedValue('OK'),
  };
  return {
    getRedisClient: () => mockRedis,
    createBullMQConnection: () => mockRedis,
    closeRedis: jest.fn().mockResolvedValue(undefined),
  };
});

describe('Concurrency: Oversell & Idempotency Lock Contention', () => {
  it('allows only available units across 10 parallel Promise.all reservations', async () => {
    const stock = 4;
    let reserved = 0;

    // Serialize row lock simulation to mimic PostgreSQL SELECT ... FOR UPDATE
    let lockChain = Promise.resolve();
    const withRowLock = <T>(fn: () => Promise<T>): Promise<T> => {
      const next = lockChain.then(fn, fn);
      lockChain = next.then(
        () => undefined,
        () => undefined
      );
      return next;
    };

    const results = await Promise.allSettled(
      Array.from({ length: 10 }).map((_, idx) =>
        withRowLock(async () => {
          const tx = {
            $queryRaw: async () => [
              {
                id: 'var-race',
                sku: 'CX-RACE-01',
                stockQuantity: stock,
                reservedQuantity: reserved,
                lowStockThreshold: 1,
                productId: 'prod-race',
              },
            ],
            $executeRaw: async () => {
              reserved += 1;
              return 1;
            },
            inventoryReservation: {
              create: async () => ({ id: `res-${idx}` }),
            },
          };
          await reserveInventoryInTx(
            tx as unknown as Parameters<typeof reserveInventoryInTx>[0],
            `order-${idx}`,
            [{ variantId: 'var-race', quantity: 1 }],
            new Date(Date.now() + 60_000)
          );
        })
      )
    );

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(4);
    expect(rejected).toHaveLength(6);
    for (const r of rejected) {
      expect((r as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
    }
    expect(reserved).toBe(stock);
  });

  it('rejects concurrent duplicate Idempotency-Key requests with 409 Conflict', async () => {
    const app = createApp();
    const token = jwt.sign(
      { sub: 'cust-race', email: 'race@commercex.dev', role: UserRole.CUSTOMER, jti: 'jti-race' },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '15m' }
    );

    (prisma.idempotencyKey.findUnique as jest.Mock).mockResolvedValue(null);

    // Pre-acquire the Redis lock to simulate an in-flight request
    const { getRedisClient } = await import('../../src/config/redis');
    await getRedisClient().set(
      'idem:lock:cust-race:POST:/api/v1/orders/checkout:race-key-1',
      '1',
      'EX',
      30,
      'NX'
    );

    const res = await request(app)
      .post('/api/v1/orders/checkout')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'race-key-1')
      .send({
        shippingAddressId: '11111111-1111-1111-1111-111111111111',
        deliveryMethod: 'STANDARD',
      });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
  });
});
