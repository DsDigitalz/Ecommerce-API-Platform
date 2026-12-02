import { Job } from 'bullmq';
import { PaymentProvider, WebhookStatus } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { logger } from '../../common/utils/logger';
import { confirmOrderPayment, reconcileStuckPendingPayments } from '../../modules/payments/payment.service';

export async function processWebhookJob(job: Job<{ webhookEventId?: string }>): Promise<void> {
  if (job.name === 'reconcile-pending-payments') {
    const count = await reconcileStuckPendingPayments();
    if (count > 0) {
      logger.info({ count }, 'Reconciled pending payments');
    }
    return;
  }

  if (!job.data.webhookEventId) return;

  const event = await prisma.webhookEvent.findUnique({
    where: { id: job.data.webhookEventId },
  });

  if (!event || event.status === WebhookStatus.PROCESSED) {
    return;
  }

  try {
    const payload = event.payload as {
      data?: { id?: string | number; reference?: string; tx_ref?: string; amount?: number; status?: string };
    };

    if (
      (event.provider === PaymentProvider.PAYSTACK && event.eventType === 'charge.success') ||
      (event.provider === PaymentProvider.FLUTTERWAVE &&
        event.eventType === 'charge.completed' &&
        payload?.data?.status === 'successful')
    ) {
      const reference: string | undefined =
        event.provider === PaymentProvider.PAYSTACK
          ? payload?.data?.reference
          : payload?.data?.tx_ref;

      const amountMinor: number =
        event.provider === PaymentProvider.PAYSTACK
          ? Number(payload?.data?.amount ?? 0)
          : Math.round(Number(payload?.data?.amount ?? 0) * 100);

      const providerRef: string | undefined = payload?.data?.id
        ? String(payload.data.id)
        : undefined;

      if (reference) {
        await confirmOrderPayment({
          reference,
          amountMinor,
          providerRef,
          rawResponse: payload,
        });
      }
    }

    await prisma.webhookEvent.update({
      where: { id: event.id },
      data: { status: WebhookStatus.PROCESSED, processedAt: new Date() },
    });
  } catch (error) {
    await prisma.webhookEvent.update({
      where: { id: event.id },
      data: {
        status: WebhookStatus.FAILED,
        error: error instanceof Error ? error.message : 'Unknown error',
      },
    });
    logger.error({ error, webhookEventId: event.id }, 'Webhook processing failed');
    throw error;
  }
}
