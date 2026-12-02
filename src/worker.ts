import { Worker } from 'bullmq';
import { createBullMQConnection, closeRedis } from './config/redis';
import { prisma } from './config/prisma';
import { logger } from './common/utils/logger';
import { QUEUE_NAMES, getInventoryQueue, getWebhookQueue, closeQueues } from './jobs/queues';
import { processEmailJob } from './jobs/processors/email.processor';
import { processInventoryJob } from './jobs/processors/inventory.processor';
import { processWebhookJob } from './jobs/processors/webhook.processor';

async function startWorkers(): Promise<void> {
  const emailWorker = new Worker(QUEUE_NAMES.EMAIL, processEmailJob, {
    connection: createBullMQConnection(),
    concurrency: 5,
  });

  const inventoryWorker = new Worker(QUEUE_NAMES.INVENTORY, processInventoryJob, {
    connection: createBullMQConnection(),
    concurrency: 3,
  });

  const webhookWorker = new Worker(QUEUE_NAMES.WEBHOOKS, processWebhookJob, {
    connection: createBullMQConnection(),
    concurrency: 5,
  });

  // Register repeatable reservation sweep every 2 minutes
  await getInventoryQueue().add(
    'sweep-expired-reservations',
    {},
    {
      repeat: { every: 120_000 },
      jobId: 'repeat-sweep-expired-reservations',
    }
  );

  // Register repeatable pending-payment reconciliation every 5 minutes
  await getWebhookQueue().add(
    'reconcile-pending-payments',
    {},
    {
      repeat: { every: 300_000 },
      jobId: 'repeat-reconcile-pending-payments',
    }
  );

  logger.info('CommerceX BullMQ workers started');

  const shutdown = async () => {
    logger.info('Shutting down BullMQ workers...');
    await Promise.all([emailWorker.close(), inventoryWorker.close(), webhookWorker.close()]);
    await closeQueues();
    await closeRedis();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void startWorkers();
