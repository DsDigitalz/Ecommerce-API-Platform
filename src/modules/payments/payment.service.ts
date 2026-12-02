import {
  OrderStatus,
  PaymentProvider,
  PaymentStatus,
  Prisma,
  WebhookStatus,
} from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import { prisma } from '../../config/prisma';
import { env } from '../../config/env';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../../common/errors/AppError';
import { generateRandomToken } from '../../common/utils/crypto';
import { consumeReservationsInTx } from '../inventory/inventory.service';
import { invalidateNamespace } from '../../common/utils/cache';
import { enqueueEmail, enqueueWebhookProcessing } from '../../jobs/queues';
import { getPaymentGateway } from './payment.gateway';

export async function initializeOrderPayment(params: {
  orderId: string;
  userId: string;
  userEmail: string;
  provider: PaymentProvider;
  callbackUrl?: string;
}) {
  const order = await prisma.order.findUnique({
    where: { id: params.orderId },
    include: { payments: true },
  });

  if (!order) throw new NotFoundError('Order not found');
  if (order.userId !== params.userId) throw new ForbiddenError('Access denied');

  if (order.status !== OrderStatus.PENDING_PAYMENT) {
    throw new ConflictError(`Order cannot be paid in status ${order.status}`);
  }

  const alreadyPaid = order.payments.some((p) => p.status === PaymentStatus.SUCCESS);
  if (alreadyPaid) {
    throw new ConflictError('Order has already been paid');
  }

  const reference = `PAY-${order.orderNumber}-${generateRandomToken(4).toUpperCase()}`;
  const gateway = getPaymentGateway(params.provider);

  const gatewayRes = await gateway.initialize({
    email: params.userEmail,
    amountMinor: order.totalMinor,
    currency: order.currency,
    reference,
    callbackUrl: params.callbackUrl,
    metadata: { orderId: order.id, orderNumber: order.orderNumber },
  });

  const payment = await prisma.payment.create({
    data: {
      orderId: order.id,
      reference,
      provider: params.provider,
      status: PaymentStatus.PENDING,
      amountMinor: order.totalMinor,
      currency: order.currency,
      rawResponse: gatewayRes as unknown as Prisma.InputJsonValue,
    },
  });

  return {
    payment,
    authorizationUrl: gatewayRes.authorizationUrl,
  };
}

export async function confirmOrderPayment(params: {
  reference: string;
  amountMinor: number;
  providerRef?: string;
  rawResponse?: Record<string, unknown>;
}) {
  const payment = await prisma.payment.findUnique({
    where: { reference: params.reference },
    include: { order: { include: { user: { select: { email: true, firstName: true } } } } },
  });

  if (!payment) throw new NotFoundError('Payment reference not found');

  if (payment.status === PaymentStatus.SUCCESS) {
    return payment;
  }

  if (params.amountMinor > 0 && params.amountMinor !== payment.amountMinor) {
    throw new BadRequestError('Paid amount mismatch with expected order total');
  }

  const updated = await prisma.$transaction(async (tx) => {
    const existingSuccess = await tx.payment.findFirst({
      where: { orderId: payment.orderId, status: PaymentStatus.SUCCESS },
    });
    if (existingSuccess) {
      return existingSuccess;
    }

    const paidPayment = await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: PaymentStatus.SUCCESS,
        providerRef: params.providerRef,
        rawResponse: (params.rawResponse ?? {}) as Prisma.InputJsonValue,
        paidAt: new Date(),
      },
    });

    await consumeReservationsInTx(tx, payment.orderId);

    await tx.order.update({
      where: { id: payment.orderId },
      data: { status: OrderStatus.CONFIRMED },
    });

    return paidPayment;
  });

  await invalidateNamespace('products');
  await enqueueEmail('order-confirmed', {
    to: payment.order.user.email,
    subject: `Order ${payment.order.orderNumber} Confirmed`,
    html: `<p>Hi ${payment.order.user.firstName}, your payment for order <strong>${payment.order.orderNumber}</strong> is confirmed.</p>`,
  });

  return updated;
}

export async function verifyPaymentTransaction(reference: string, userId: string) {
  const payment = await prisma.payment.findUnique({
    where: { reference },
    include: { order: true },
  });

  if (!payment) throw new NotFoundError('Payment not found');
  if (payment.order.userId !== userId) throw new ForbiddenError('Access denied');

  if (payment.status === PaymentStatus.SUCCESS) {
    return payment;
  }

  const gateway = getPaymentGateway(payment.provider);
  const verification = await gateway.verify(reference);

  if (verification.status === 'SUCCESS') {
    return confirmOrderPayment({
      reference,
      amountMinor: verification.amountMinor,
      providerRef: verification.providerRef,
      rawResponse: verification.raw,
    });
  }

  if (verification.status === 'FAILED') {
    return prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: PaymentStatus.FAILED,
        rawResponse: verification.raw as Prisma.InputJsonValue,
      },
    });
  }

  return payment;
}

export interface WebhookPayload {
  event?: string;
  id?: string | number;
  data?: {
    id?: string | number;
    reference?: string;
    tx_ref?: string;
    amount?: number;
    status?: string;
  };
}

export async function ingestWebhookEvent(params: {
  provider: PaymentProvider;
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
  payload: WebhookPayload;
}) {
  const gateway = getPaymentGateway(params.provider);
  const valid = gateway.verifyWebhookSignature(params.rawBody, params.headers);
  if (!valid) {
    throw new UnauthorizedError('Invalid webhook signature');
  }

  const eventType = String(params.payload?.event ?? 'unknown');
  const eventId = String(
    params.payload?.data?.id ?? params.payload?.id ?? `${params.provider}:${uuidv4()}`
  );
  const compositeEventId = `${params.provider}:${eventType}:${eventId}`;

  const existing = await prisma.webhookEvent.findUnique({
    where: { eventId: compositeEventId },
  });
  if (existing) {
    return { deduplicated: true, event: existing };
  }

  const created = await prisma.webhookEvent.create({
    data: {
      provider: params.provider,
      eventId: compositeEventId,
      eventType,
      payload: params.payload as Prisma.InputJsonValue,
      status: WebhookStatus.RECEIVED,
    },
  });

  if (env.NODE_ENV === 'test') {
    // In test mode without background worker, execute synchronously for deterministic tests
    if (
      (params.provider === PaymentProvider.PAYSTACK && eventType === 'charge.success') ||
      (params.provider === PaymentProvider.FLUTTERWAVE &&
        eventType === 'charge.completed' &&
        params.payload?.data?.status === 'successful')
    ) {
      const ref =
        params.provider === PaymentProvider.PAYSTACK
          ? params.payload?.data?.reference
          : params.payload?.data?.tx_ref;
      const amt =
        params.provider === PaymentProvider.PAYSTACK
          ? Number(params.payload?.data?.amount ?? 0)
          : Math.round(Number(params.payload?.data?.amount ?? 0) * 100);
      if (ref) {
        await confirmOrderPayment({
          reference: ref,
          amountMinor: amt,
          providerRef: String(eventId),
          rawResponse: params.payload as unknown as Record<string, unknown>,
        });
      }
      await prisma.webhookEvent.update({
        where: { id: created.id },
        data: { status: WebhookStatus.PROCESSED, processedAt: new Date() },
      });
    }
  } else {
    await enqueueWebhookProcessing(created.id);
  }

  return { deduplicated: false, event: created };
}

export async function reconcileStuckPendingPayments(): Promise<number> {
  const cutoff = new Date(Date.now() - 10 * 60_000);
  const pending = await prisma.payment.findMany({
    where: {
      status: PaymentStatus.PENDING,
      createdAt: { lt: cutoff },
    },
    include: { order: true },
    take: 50,
  });

  let reconciled = 0;
  for (const payment of pending) {
    try {
      await verifyPaymentTransaction(payment.reference, payment.order.userId);
      reconciled += 1;
    } catch {
      // Leave for next reconciliation sweep
    }
  }
  return reconciled;
}
