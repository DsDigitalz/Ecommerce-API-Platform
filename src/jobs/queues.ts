import { Queue, JobsOptions } from 'bullmq';
import { createBullMQConnection } from '../config/redis';
import { env } from '../config/env';

export const QUEUE_NAMES = {
  EMAIL: 'commercex-email',
  INVENTORY: 'commercex-inventory',
  WEBHOOKS: 'commercex-webhooks',
} as const;

const defaultJobOptions: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: { count: 500 },
  removeOnFail: { count: 1000 },
};

let emailQueue: Queue | null = null;
let inventoryQueue: Queue | null = null;
let webhookQueue: Queue | null = null;

export function getEmailQueue(): Queue {
  if (!emailQueue) {
    emailQueue = new Queue(QUEUE_NAMES.EMAIL, {
      connection: createBullMQConnection(),
      defaultJobOptions,
    });
  }
  return emailQueue;
}

export function getInventoryQueue(): Queue {
  if (!inventoryQueue) {
    inventoryQueue = new Queue(QUEUE_NAMES.INVENTORY, {
      connection: createBullMQConnection(),
      defaultJobOptions,
    });
  }
  return inventoryQueue;
}

export function getWebhookQueue(): Queue {
  if (!webhookQueue) {
    webhookQueue = new Queue(QUEUE_NAMES.WEBHOOKS, {
      connection: createBullMQConnection(),
      defaultJobOptions,
    });
  }
  return webhookQueue;
}

export async function enqueueEmail(
  name: string,
  data: { to: string; subject: string; html: string }
): Promise<void> {
  if (env.NODE_ENV === 'test') return;
  await getEmailQueue().add(name, data);
}

export async function scheduleReservationExpiry(
  orderId: string,
  delayMs: number
): Promise<void> {
  if (env.NODE_ENV === 'test') return;
  await getInventoryQueue().add(
    'expire-order-reservation',
    { orderId },
    { delay: delayMs, jobId: `expire-res-${orderId}` }
  );
}

export async function enqueueLowStockAlert(data: {
  variantId: string;
  sku: string;
  productName: string;
  availableStock: number;
  threshold: number;
  sellerEmail: string;
}): Promise<void> {
  if (env.NODE_ENV === 'test') return;
  await getInventoryQueue().add('low-stock-alert', data);
}

export async function enqueueWebhookProcessing(webhookEventId: string): Promise<void> {
  if (env.NODE_ENV === 'test') return;
  await getWebhookQueue().add(
    'process-payment-webhook',
    { webhookEventId },
    { jobId: `webhook-${webhookEventId}` }
  );
}

export async function closeQueues(): Promise<void> {
  await Promise.all([
    emailQueue?.close().catch(() => undefined),
    inventoryQueue?.close().catch(() => undefined),
    webhookQueue?.close().catch(() => undefined),
  ]);
  emailQueue = null;
  inventoryQueue = null;
  webhookQueue = null;
}
