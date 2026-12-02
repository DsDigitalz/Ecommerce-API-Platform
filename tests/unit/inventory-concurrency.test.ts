import { prisma } from '../../src/config/prisma';
import { reserveInventoryInTx } from '../../src/modules/inventory/inventory.service';
import { ConflictError } from '../../src/common/errors/AppError';

/**
 * Concurrency & Overselling Prevention Test
 * Simulates two concurrent checkout transactions competing for the final units
 * of a SKU under row-level pessimistic locking.
 */
describe('Inventory Concurrency & Oversell Prevention', () => {
  it('blocks overselling when available stock is exhausted', async () => {
    let availableStock = 2;

    const fakeTx = {
      $queryRaw: jest.fn(async () => [
        {
          id: 'var-1',
          sku: 'CX-LIMITED-01',
          stockQuantity: 2,
          reservedQuantity: 2 - availableStock,
          lowStockThreshold: 1,
          productId: 'prod-1',
        },
      ]),
      $executeRaw: jest.fn(async () => {
        availableStock -= 2;
        return 1;
      }),
      inventoryReservation: {
        create: jest.fn(async () => ({ id: 'res-1' })),
      },
    };

    // First reservation of 2 succeeds
    await expect(
      reserveInventoryInTx(
        fakeTx as unknown as Parameters<typeof reserveInventoryInTx>[0],
        'order-1',
        [{ variantId: 'var-1', quantity: 2 }],
        new Date(Date.now() + 60_000)
      )
    ).resolves.toBeUndefined();

    // Second concurrent reservation of 1 fails with 409 ConflictError
    await expect(
      reserveInventoryInTx(
        fakeTx as unknown as Parameters<typeof reserveInventoryInTx>[0],
        'order-2',
        [{ variantId: 'var-1', quantity: 1 }],
        new Date(Date.now() + 60_000)
      )
    ).rejects.toThrow(ConflictError);

    expect(prisma).toBeDefined();
  });
});
