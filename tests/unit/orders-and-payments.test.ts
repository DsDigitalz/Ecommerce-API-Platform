import { DeliveryMethod, OrderStatus, PaymentProvider, PaymentStatus, UserRole } from '@prisma/client';
import { prisma } from '../../src/config/prisma';
import {
  cancelOrder,
  checkoutFromCart,
  refundOrder,
  updateOrderStatus,
} from '../../src/modules/orders/orders.service';
import {
  confirmOrderPayment,
  ingestWebhookEvent,
  reconcileStuckPendingPayments,
} from '../../src/modules/payments/payment.service';
import { hmacSha512 } from '../../src/common/utils/crypto';
import { env } from '../../src/config/env';

jest.mock('../../src/config/prisma', () => {
  const mockTx = {
    cart: { findUnique: jest.fn(), update: jest.fn() },
    cartItem: { deleteMany: jest.fn() },
    discountCode: { update: jest.fn() },
    order: { create: jest.fn(), update: jest.fn() },
    orderItem: { findMany: jest.fn() },
    payment: { findFirst: jest.fn(), update: jest.fn() },
    inventoryReservation: {
      create: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      updateMany: jest.fn(),
    },
    $queryRaw: jest.fn(),
    $executeRaw: jest.fn(),
  };

  return {
    prisma: {
      __mockTx: mockTx,
      $transaction: jest.fn(async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx)),
      shippingAddress: { findUnique: jest.fn() },
      order: { findUnique: jest.fn(), update: jest.fn() },
      payment: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn() },
      webhookEvent: { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
    },
  };
});

jest.mock('../../src/config/redis', () => ({
  getRedisClient: () => ({
    get: jest.fn().mockResolvedValue('1'),
    set: jest.fn().mockResolvedValue('OK'),
    incr: jest.fn().mockResolvedValue(2),
  }),
  createBullMQConnection: jest.fn(),
  closeRedis: jest.fn(),
}));

describe('Orders & Payments Service Workflows', () => {
  const mockTx = (prisma as unknown as { __mockTx: Record<string, any> }).__mockTx;

  it('creates an order from cart, reserves stock, and clears cart', async () => {
    (prisma.shippingAddress.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'addr-1',
      userId: 'user-1',
      state: 'Lagos',
    });

    mockTx.cart.findUnique.mockResolvedValueOnce({
      id: 'cart-1',
      userId: 'user-1',
      discountCodeId: null,
      discountCode: null,
      items: [
        {
          variantId: 'var-1',
          quantity: 2,
          variant: {
            sku: 'CX-1',
            name: 'Black',
            priceMinor: 100000,
            weightGrams: 500,
            product: { name: 'Headphones' },
          },
        },
      ],
    });

    mockTx.order.create.mockResolvedValueOnce({
      id: 'ord-1',
      orderNumber: 'CMX-123',
      totalMinor: 450000,
      items: [],
      shipment: {},
    });

    mockTx.$queryRaw.mockResolvedValueOnce([
      {
        id: 'var-1',
        sku: 'CX-1',
        stockQuantity: 10,
        reservedQuantity: 0,
        lowStockThreshold: 2,
        productId: 'prod-1',
      },
    ]);

    const order = await checkoutFromCart('user-1', {
      shippingAddressId: 'addr-1',
      deliveryMethod: DeliveryMethod.STANDARD,
    });

    expect(order.id).toBe('ord-1');
    expect(mockTx.cartItem.deleteMany).toHaveBeenCalledWith({ where: { cartId: 'cart-1' } });
    expect(mockTx.inventoryReservation.create).toHaveBeenCalledTimes(1);
  });

  it('cancels a confirmed order and restores stock', async () => {
    (prisma.order.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'ord-1',
      userId: 'user-1',
      status: OrderStatus.CONFIRMED,
    });
    mockTx.orderItem.findMany.mockResolvedValueOnce([{ variantId: 'var-1', quantity: 2 }]);
    mockTx.order.update.mockResolvedValueOnce({ id: 'ord-1', status: OrderStatus.CANCELLED });

    const cancelled = await cancelOrder('ord-1', 'user-1', UserRole.CUSTOMER, 'Changed mind');
    expect(cancelled.status).toBe(OrderStatus.CANCELLED);
    expect(mockTx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it('refunds a delivered order via payment gateway and restores stock', async () => {
    (prisma.order.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'ord-2',
      status: OrderStatus.DELIVERED,
      payments: [
        {
          id: 'pay-1',
          provider: PaymentProvider.PAYSTACK,
          reference: 'PAY-1',
          providerRef: '12345',
          amountMinor: 250000,
        },
      ],
      items: [{ variantId: 'var-1', quantity: 1 }],
    });
    mockTx.order.update.mockResolvedValueOnce({ id: 'ord-2', status: OrderStatus.REFUNDED });

    const refunded = await refundOrder('ord-2', 'Damaged item');
    expect(refunded.status).toBe(OrderStatus.REFUNDED);
    expect(mockTx.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'pay-1' },
        data: expect.objectContaining({ status: PaymentStatus.REFUNDED }),
      })
    );
  });

  it('validates order status transition guards', async () => {
    (prisma.order.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'ord-3',
      status: OrderStatus.CANCELLED,
    });
    await expect(updateOrderStatus('ord-3', OrderStatus.SHIPPED)).rejects.toThrow(
      /Invalid order transition/
    );
  });

  it('processes valid Flutterwave webhook and confirms order payment', async () => {
    const payload = {
      event: 'charge.completed',
      data: { id: 777, tx_ref: 'PAY-FLW-1', amount: 5000, status: 'successful' },
    };
    const rawBody = Buffer.from(JSON.stringify(payload));

    (prisma.webhookEvent.findUnique as jest.Mock).mockResolvedValueOnce(null);
    (prisma.webhookEvent.create as jest.Mock).mockResolvedValueOnce({ id: 'wh-flw-1' });
    (prisma.payment.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'pay-flw-1',
      orderId: 'ord-flw-1',
      status: PaymentStatus.PENDING,
      amountMinor: 500000,
      order: { orderNumber: 'CMX-777', user: { email: 'buyer@commercex.dev', firstName: 'Ada' } },
    });
    mockTx.payment.findFirst.mockResolvedValueOnce(null);
    mockTx.payment.update.mockResolvedValueOnce({ id: 'pay-flw-1', status: PaymentStatus.SUCCESS });

    const res = await ingestWebhookEvent({
      provider: PaymentProvider.FLUTTERWAVE,
      rawBody,
      headers: { 'verif-hash': env.FLUTTERWAVE_WEBHOOK_HASH },
      payload,
    });

    expect(res.deduplicated).toBe(false);
    expect(mockTx.order.update).toHaveBeenCalledWith({
      where: { id: 'ord-flw-1' },
      data: { status: OrderStatus.CONFIRMED },
    });
  });

  it('rejects Paystack webhook with mismatched amount during confirmation', async () => {
    (prisma.payment.findUnique as jest.Mock).mockResolvedValueOnce({
      id: 'pay-bad',
      orderId: 'ord-bad',
      status: PaymentStatus.PENDING,
      amountMinor: 500000,
      order: { orderNumber: 'CMX-BAD', user: { email: 'b@c.dev', firstName: 'B' } },
    });

    await expect(
      confirmOrderPayment({ reference: 'PAY-BAD', amountMinor: 100000 })
    ).rejects.toThrow(/amount mismatch/i);

    const sig = hmacSha512('{}', 'wrong-secret');
    await expect(
      ingestWebhookEvent({
        provider: PaymentProvider.PAYSTACK,
        rawBody: Buffer.from('{}'),
        headers: { 'x-paystack-signature': sig },
        payload: {},
      })
    ).rejects.toThrow(/Invalid webhook signature/);

    (prisma.payment.findMany as jest.Mock).mockResolvedValueOnce([]);
    await expect(reconcileStuckPendingPayments()).resolves.toBe(0);
  });
});
