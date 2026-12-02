import { createApp } from './app';
import { env } from './config/env';
import { prisma } from './config/prisma';
import { closeRedis } from './config/redis';
import { closeQueues } from './jobs/queues';
import { logger } from './common/utils/logger';

const app = createApp();

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT, env: env.NODE_ENV }, 'CommerceX API server listening');
});

async function gracefulShutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'Graceful shutdown initiated');
  server.close(async () => {
    await closeQueues();
    await closeRedis();
    await prisma.$disconnect();
    logger.info('CommerceX API server stopped');
    process.exit(0);
  });
}

process.on('SIGINT', () => void gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => void gracefulShutdown('SIGTERM'));
