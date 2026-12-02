import { NextFunction, Request, Response } from 'express';
import { getRedisClient } from '../../config/redis';
import { TooManyRequestsError } from '../errors/AppError';

interface RateLimitOptions {
  keyPrefix: string;
  windowSeconds: number;
  maxRequests: number;
  keyGenerator?: (req: Request) => string;
}

const memoryFallback = new Map<string, { count: number; resetAt: number }>();

export function rateLimit(options: RateLimitOptions) {
  const { keyPrefix, windowSeconds, maxRequests, keyGenerator } = options;

  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const identifier = keyGenerator
      ? keyGenerator(req)
      : req.user?.id ?? req.ip ?? 'anonymous';
    const key = `rl:${keyPrefix}:${identifier}`;

    let currentCount = 0;
    let ttlSeconds = windowSeconds;

    try {
      const redis = getRedisClient();
      currentCount = await redis.incr(key);
      if (currentCount === 1) {
        await redis.expire(key, windowSeconds);
      } else {
        const ttl = await redis.ttl(key);
        if (ttl > 0) ttlSeconds = ttl;
      }
    } catch {
      const now = Date.now();
      const entry = memoryFallback.get(key);
      if (!entry || entry.resetAt <= now) {
        memoryFallback.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
        currentCount = 1;
        ttlSeconds = windowSeconds;
      } else {
        entry.count += 1;
        currentCount = entry.count;
        ttlSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      }
    }

    const remaining = Math.max(0, maxRequests - currentCount);
    res.setHeader('X-RateLimit-Limit', String(maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(ttlSeconds));

    if (currentCount > maxRequests) {
      next(new TooManyRequestsError());
      return;
    }

    next();
  };
}
