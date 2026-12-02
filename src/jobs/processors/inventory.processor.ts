import { Job } from 'bullmq';
import { OrderStatus, ReservationStatus } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { logger } from '../../common/utils/logger';
import { enqueueEmail } from '../queues';

export async function releaseExpiredReservationsForOrder(orderId: string): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: orderId },
      include: { reservations: { where: { status: ReservationStatus.ACTIVE } } },
    });

    if (!order || order.status !== OrderStatus.PENDING_PAYMENT) {
      return 0;
    }

    if (order.reservations.length === 0) {
      return 0;
    }

    const sortedReservations = [...order.reservations].sort((a, b) =>
      a.variantId.localeCompare(b.variantId)
    );

    for (const res of sortedReservations) {
      await tx.$executeRaw`
        UPDATE "ProductVariant"
        SET "reservedQuantity" = GREATEST(0, "reservedQuantity" - ${res.quantity}),
            "version" = "version" + 1
        WHERE id = ${res.variantId}
      `;
    }

    await tx.inventoryReservation.updateMany({
      where: { orderId, status: ReservationStatus.ACTIVE },
      data: { status: ReservationStatus.EXPIRED },
    });

    await tx.order.update({
      where: { id: orderId },
      data: {
        status: OrderStatus.CANCELLED,
        cancelledReason: 'Payment reservation expired',
      },
    });

    return sortedReservations.length;
  });
}

export async function sweepAllExpiredReservations(): Promise<number> {
  const expired = await prisma.inventoryReservation.findMany({
    where: {
      status: ReservationStatus.ACTIVE,
      expiresAt: { lt: new Date() },
    },
    select: { orderId: true },
    distinct: ['orderId'],
  });

  let totalReleased = 0;
  for (const item of expired) {
    totalReleased += await releaseExpiredReservationsForOrder(item.orderId);
  }
  return totalReleased;
}

export async function processInventoryJob(job: Job): Promise<void> {
  if (job.name === 'expire-order-reservation') {
    const { orderId } = job.data as { orderId: string };
    const released = await releaseExpiredReservationsForOrder(orderId);
    logger.info({ orderId, released }, 'Processed order reservation expiration');
    return;
  }

  if (job.name === 'sweep-expired-reservations') {
    const released = await sweepAllExpiredReservations();
    if (released > 0) {
      logger.info({ released }, 'Swept expired inventory reservations');
    }
    return;
  }

  if (job.name === 'low-stock-alert') {
    const data = job.data as {
      variantId: string;
      sku: string;
      productName: string;
      availableStock: number;
      threshold: number;
      sellerEmail: string;
    };
    await enqueueEmail('low-stock-notification', {
      to: data.sellerEmail,
      subject: `[CommerceX Alert] Low stock for ${data.productName} (${data.sku})`,
      html: `<p>Variant <strong>${data.sku}</strong> of <strong>${data.productName}</strong> has <strong>${data.availableStock}</strong> units available (threshold: ${data.threshold}).</p>`,
    });
  }
}
