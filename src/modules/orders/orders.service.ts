import {
  DeliveryMethod,
  OrderStatus,
  PaymentStatus,
  Prisma,
  ShipmentStatus,
  UserRole,
} from '@prisma/client';
import { prisma } from '../../config/prisma';
import { env } from '../../config/env';
import {
  BadRequestError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/AppError';
import { calculateDiscountAmount } from '../cart/cart.service';
import {
  lockAndReserveVariantsInTx,
  releaseReservationsInTx,
} from '../inventory/inventory.service';
import { calculateDeliveryFee, generateTrackingNumber } from '../shipping/shipping.service';
import { invalidateNamespace } from '../../common/utils/cache';
import { scheduleReservationExpiry } from '../../jobs/queues';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { getPaymentGateway } from '../payments/payment.gateway';

const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  PENDING_PAYMENT: [OrderStatus.CONFIRMED, OrderStatus.CANCELLED],
  CONFIRMED: [OrderStatus.PROCESSING, OrderStatus.CANCELLED, OrderStatus.REFUNDED],
  PROCESSING: [OrderStatus.SHIPPED, OrderStatus.CANCELLED],
  SHIPPED: [OrderStatus.DELIVERED],
  DELIVERED: [OrderStatus.REFUNDED],
  CANCELLED: [],
  REFUNDED: [],
};

export function canTransitionOrderStatus(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_ORDER_TRANSITIONS[from].includes(to);
}

export async function checkoutFromCart(
  userId: string,
  input: {
    shippingAddressId: string;
    deliveryMethod: DeliveryMethod;
    notes?: string;
  }
) {
  const address = await prisma.shippingAddress.findUnique({
    where: { id: input.shippingAddressId },
  });
  if (!address || address.userId !== userId) {
    throw new NotFoundError('Shipping address not found');
  }

  const reservationExpiresAt = new Date(
    Date.now() + env.RESERVATION_TTL_MINUTES * 60_000
  );

  const order = await prisma.$transaction(async (tx) => {
    const cart = await tx.cart.findUnique({
      where: { userId },
      include: {
        discountCode: true,
        items: {
          include: {
            variant: {
              include: { product: true },
            },
          },
        },
      },
    });

    if (!cart || cart.items.length === 0) {
      throw new BadRequestError('Shopping cart is empty');
    }

    const subtotalMinor = cart.items.reduce(
      (sum, item) => sum + item.variant.priceMinor * item.quantity,
      0
    );
    const totalWeightGrams = cart.items.reduce(
      (sum, item) => sum + item.variant.weightGrams * item.quantity,
      0
    );

    let discountMinor = 0;
    if (cart.discountCode) {
      discountMinor = calculateDiscountAmount(subtotalMinor, cart.discountCode);
      await tx.discountCode.update({
        where: { id: cart.discountCode.id },
        data: { usedCount: { increment: 1 } },
      });
    }

    const { feeMinor: shippingMinor, estimatedDeliveryAt } = calculateDeliveryFee({
      method: input.deliveryMethod,
      totalWeightGrams,
      state: address.state,
    });

    const totalMinor = Math.max(0, subtotalMinor - discountMinor) + shippingMinor;
    const orderNumber = `CMX-${Date.now().toString().slice(-6)}-${Math.random()
      .toString(36)
      .slice(2, 6)
      .toUpperCase()}`;

    // Lock ProductVariant rows FOR UPDATE before inserting OrderItem rows to prevent FK lock-upgrade deadlocks
    const reservedItems = await lockAndReserveVariantsInTx(
      tx,
      cart.items.map((i) => ({ variantId: i.variantId, quantity: i.quantity }))
    );

    const createdOrder = await tx.order.create({
      data: {
        orderNumber,
        userId,
        discountCodeId: cart.discountCodeId,
        status: OrderStatus.PENDING_PAYMENT,
        subtotalMinor,
        discountMinor,
        shippingMinor,
        totalMinor,
        currency: env.DEFAULT_CURRENCY,
        shippingSnapshot: address as unknown as Prisma.InputJsonValue,
        notes: input.notes,
        items: {
          create: cart.items.map((item) => ({
            variantId: item.variantId,
            productName: item.variant.product.name,
            variantName: item.variant.name,
            sku: item.variant.sku,
            unitPriceMinor: item.variant.priceMinor,
            quantity: item.quantity,
            totalMinor: item.variant.priceMinor * item.quantity,
          })),
        },
        shipment: {
          create: {
            method: input.deliveryMethod,
            status: ShipmentStatus.PENDING,
            trackingNumber: generateTrackingNumber(),
            feeMinor: shippingMinor,
            estimatedDeliveryAt,
            trackingEvents: [
              {
                status: ShipmentStatus.PENDING,
                note: 'Order created, awaiting payment confirmation',
                timestamp: new Date().toISOString(),
              },
            ],
          },
        },
      },
      include: { items: true, shipment: true },
    });

    for (const item of reservedItems) {
      await tx.inventoryReservation.create({
        data: {
          variantId: item.variantId,
          orderId: createdOrder.id,
          quantity: item.quantity,
          status: 'ACTIVE',
          expiresAt: reservationExpiresAt,
        },
      });
    }

    await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
    await tx.cart.update({ where: { id: cart.id }, data: { discountCodeId: null } });

    return createdOrder;
  }, { timeout: 15000 });

  await scheduleReservationExpiry(order.id, env.RESERVATION_TTL_MINUTES * 60_000);
  await invalidateNamespace('products');

  return order;
}

export async function listUserOrders(userId: string, page: number, limit: number) {
  const where = { userId };
  const [total, items] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      include: { items: true, shipment: true, payments: true },
    }),
  ]);
  return { items, meta: buildPaginationMeta(page, limit, total) };
}

export async function listSellerOrders(sellerId: string, page: number, limit: number) {
  const where: Prisma.OrderWhereInput = {
    items: { some: { variant: { product: { sellerId } } } },
  };
  const [total, items] = await Promise.all([
    prisma.order.count({ where }),
    prisma.order.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
      include: {
        items: {
          where: { variant: { product: { sellerId } } },
        },
        shipment: true,
      },
    }),
  ]);
  return { items, meta: buildPaginationMeta(page, limit, total) };
}

export async function getOrderById(orderId: string, actorId: string, role: UserRole) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { items: true, shipment: true, payments: true },
  });
  if (!order) throw new NotFoundError('Order not found');
  if (role === UserRole.CUSTOMER && order.userId !== actorId) {
    throw new ForbiddenError('Access denied');
  }
  return order;
}

export async function cancelOrder(
  orderId: string,
  actorId: string,
  role: UserRole,
  reason?: string
) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new NotFoundError('Order not found');
  if (role === UserRole.CUSTOMER && order.userId !== actorId) {
    throw new ForbiddenError('Access denied');
  }
  if (!canTransitionOrderStatus(order.status, OrderStatus.CANCELLED)) {
    throw new BadRequestError(`Cannot cancel an order in status ${order.status}`);
  }

  const updated = await prisma.$transaction(async (tx) => {
    if (order.status === OrderStatus.PENDING_PAYMENT) {
      await releaseReservationsInTx(tx, order.id);
    } else if (order.status === OrderStatus.CONFIRMED || order.status === OrderStatus.PROCESSING) {
      const items = await tx.orderItem.findMany({ where: { orderId: order.id } });
      for (const item of items) {
        await tx.$executeRaw`
          UPDATE "ProductVariant"
          SET "stockQuantity" = "stockQuantity" + ${item.quantity},
              "version" = "version" + 1
          WHERE id = ${item.variantId}
        `;
      }
    }

    return tx.order.update({
      where: { id: order.id },
      data: {
        status: OrderStatus.CANCELLED,
        cancelledReason: reason ?? 'Cancelled by user',
      },
      include: { items: true, shipment: true },
    });
  });

  await invalidateNamespace('products');
  return updated;
}

export async function updateOrderStatus(orderId: string, nextStatus: OrderStatus) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new NotFoundError('Order not found');
  if (!canTransitionOrderStatus(order.status, nextStatus)) {
    throw new BadRequestError(
      `Invalid order transition from ${order.status} to ${nextStatus}`
    );
  }
  return prisma.order.update({
    where: { id: orderId },
    data: { status: nextStatus },
  });
}

export async function refundOrder(orderId: string, reason?: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { payments: { where: { status: PaymentStatus.SUCCESS } }, items: true },
  });
  if (!order) throw new NotFoundError('Order not found');
  if (!canTransitionOrderStatus(order.status, OrderStatus.REFUNDED)) {
    throw new BadRequestError(`Order in status ${order.status} cannot be refunded`);
  }

  for (const payment of order.payments) {
    const gateway = getPaymentGateway(payment.provider);
    await gateway.refund(payment.providerRef ?? payment.reference, payment.amountMinor);
  }

  const updated = await prisma.$transaction(async (tx) => {
    for (const payment of order.payments) {
      await tx.payment.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.REFUNDED, refundedAt: new Date() },
      });
    }

    for (const item of order.items) {
      await tx.$executeRaw`
        UPDATE "ProductVariant"
        SET "stockQuantity" = "stockQuantity" + ${item.quantity},
            "version" = "version" + 1
        WHERE id = ${item.variantId}
      `;
    }

    return tx.order.update({
      where: { id: order.id },
      data: {
        status: OrderStatus.REFUNDED,
        cancelledReason: reason ?? 'Refunded by admin',
      },
    });
  });

  await invalidateNamespace('products');
  return updated;
}
