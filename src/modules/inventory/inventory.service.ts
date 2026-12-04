import { Prisma, ReservationStatus } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { ConflictError, NotFoundError } from '../../common/errors/AppError';
import { enqueueLowStockAlert } from '../../jobs/queues';
import { invalidateNamespace } from '../../common/utils/cache';

export interface ReservationLineItem {
  variantId: string;
  quantity: number;
}

/**
 * Locks variant rows in deterministic variantId order using SELECT ... FOR UPDATE,
 * validates available stock, and increments reservedQuantity.
 * Must be called BEFORE inserting OrderItem rows to prevent FK lock-upgrade deadlocks.
 */
export async function lockAndReserveVariantsInTx(
  tx: Prisma.TransactionClient,
  items: ReservationLineItem[]
): Promise<ReservationLineItem[]> {
  const sorted = [...items].sort((a, b) => a.variantId.localeCompare(b.variantId));

  for (const item of sorted) {
    const rows = await tx.$queryRaw<
      Array<{
        id: string;
        sku: string;
        stockQuantity: number;
        reservedQuantity: number;
        lowStockThreshold: number;
        productId: string;
      }>
    >`
      SELECT id, sku, "stockQuantity", "reservedQuantity", "lowStockThreshold", "productId"
      FROM "ProductVariant"
      WHERE id = ${item.variantId}
      FOR UPDATE
    `;

    const variant = rows[0];
    if (!variant) {
      throw new NotFoundError(`Product variant ${item.variantId} not found`);
    }

    const available = variant.stockQuantity - variant.reservedQuantity;
    if (available < item.quantity) {
      throw new ConflictError(
        `Insufficient stock for SKU ${variant.sku}: requested ${item.quantity}, available ${available}`,
        { variantId: variant.id, sku: variant.sku, available, requested: item.quantity }
      );
    }

    await tx.$executeRaw`
      UPDATE "ProductVariant"
      SET "reservedQuantity" = "reservedQuantity" + ${item.quantity},
          "version" = "version" + 1
      WHERE id = ${item.variantId}
    `;
  }

  return sorted;
}

/**
 * Reserves inventory for an existing order inside an active Prisma transaction.
 */
export async function reserveInventoryInTx(
  tx: Prisma.TransactionClient,
  orderId: string,
  items: ReservationLineItem[],
  expiresAt: Date
) {
  const sorted = await lockAndReserveVariantsInTx(tx, items);

  for (const item of sorted) {
    await tx.inventoryReservation.create({
      data: {
        variantId: item.variantId,
        orderId,
        quantity: item.quantity,
        status: ReservationStatus.ACTIVE,
        expiresAt,
      },
    });
  }
}

export async function consumeReservationsInTx(tx: Prisma.TransactionClient, orderId: string) {
  const reservations = await tx.inventoryReservation.findMany({
    where: { orderId, status: ReservationStatus.ACTIVE },
    orderBy: { variantId: 'asc' },
    include: {
      variant: {
        include: {
          product: {
            include: { seller: { select: { email: true } } },
          },
        },
      },
    },
  });

  for (const res of reservations) {
    await tx.$executeRaw`
      UPDATE "ProductVariant"
      SET "stockQuantity" = "stockQuantity" - ${res.quantity},
          "reservedQuantity" = GREATEST(0, "reservedQuantity" - ${res.quantity}),
          "version" = "version" + 1
      WHERE id = ${res.variantId}
    `;

    const newAvailable =
      res.variant.stockQuantity - res.quantity - Math.max(0, res.variant.reservedQuantity - res.quantity);

    if (newAvailable <= res.variant.lowStockThreshold) {
      await enqueueLowStockAlert({
        variantId: res.variantId,
        sku: res.variant.sku,
        productName: res.variant.product.name,
        availableStock: newAvailable,
        threshold: res.variant.lowStockThreshold,
        sellerEmail: res.variant.product.seller.email,
      });
    }
  }

  await tx.inventoryReservation.updateMany({
    where: { orderId, status: ReservationStatus.ACTIVE },
    data: { status: ReservationStatus.CONSUMED },
  });
}

export async function releaseReservationsInTx(tx: Prisma.TransactionClient, orderId: string) {
  const reservations = await tx.inventoryReservation.findMany({
    where: { orderId, status: ReservationStatus.ACTIVE },
    orderBy: { variantId: 'asc' },
  });

  for (const res of reservations) {
    await tx.$executeRaw`
      UPDATE "ProductVariant"
      SET "reservedQuantity" = GREATEST(0, "reservedQuantity" - ${res.quantity}),
          "version" = "version" + 1
      WHERE id = ${res.variantId}
    `;
  }

  await tx.inventoryReservation.updateMany({
    where: { orderId, status: ReservationStatus.ACTIVE },
    data: { status: ReservationStatus.RELEASED },
  });
}

export async function adjustVariantStock(variantId: string, delta: number) {
  const updated = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<
      Array<{ id: string; stockQuantity: number; reservedQuantity: number }>
    >`
      SELECT id, "stockQuantity", "reservedQuantity"
      FROM "ProductVariant"
      WHERE id = ${variantId}
      FOR UPDATE
    `;
    const variant = rows[0];
    if (!variant) throw new NotFoundError('Product variant not found');

    const nextStock = variant.stockQuantity + delta;
    if (nextStock < variant.reservedQuantity) {
      throw new ConflictError(
        `Cannot reduce stock below active reserved quantity (${variant.reservedQuantity})`
      );
    }

    return tx.productVariant.update({
      where: { id: variantId },
      data: {
        stockQuantity: nextStock,
        version: { increment: 1 },
      },
    });
  });

  await invalidateNamespace('products');
  return updated;
}
