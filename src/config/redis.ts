import Redis from 'ioredis';
import { env } from './env';
import { logger } from '../common/utils/logger';

let redisInstance: Redis | null = null;

export function getRedisClient(): Redis {
  if (!redisInstance) {
    redisInstance = new Redis(env.REDIS_URL, {
      maxRetriesPerRequest: null,
      lazyConnect: true,
      enableReadyCheck: false,
    });
    redisInstance.on('error', (err) => {
      if (env.NODE_ENV !== 'test') {
        logger.warn({ err }, 'Redis connection error');
      }
    });
  }
  return redisInstance;
}

export function createBullMQConnection(): Redis {
  return new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    lazyConnect: true,
  });
}

export async function closeRedis(): Promise<void> {
  if (redisInstance) {
    await redisInstance.quit().catch(() => undefined);
    redisInstance = null;
  }
}
