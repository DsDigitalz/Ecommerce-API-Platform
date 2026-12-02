import { NextFunction, Request, Response } from 'express';
import { prisma } from '../../config/prisma';
import { getRedisClient } from '../../config/redis';
import { BadRequestError, ConflictError, UnprocessableEntityError } from '../errors/AppError';
import { sha256 } from '../utils/crypto';

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

export function requireIdempotencyKey() {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const idempotencyKey = req.header('Idempotency-Key')?.trim();
    if (!idempotencyKey) {
      next(new BadRequestError('Idempotency-Key header is required for this operation'));
      return;
    }

    const userId = req.user?.id ?? 'anonymous';
    const route = `${req.method}:${req.baseUrl}${req.path}`;
    const requestHash = sha256(JSON.stringify(req.body ?? {}));

    const existing = await prisma.idempotencyKey.findUnique({
      where: {
        key_userId_route: { key: idempotencyKey, userId, route },
      },
    });

    if (existing && existing.expiresAt > new Date()) {
      if (existing.requestHash !== requestHash) {
        next(
          new UnprocessableEntityError(
            'Idempotency-Key cannot be reused with a different request payload'
          )
        );
        return;
      }

      res.setHeader('Idempotent-Replayed', 'true');
      res.status(existing.responseStatus).json(existing.responseBody);
      return;
    }

    const lockKey = `idem:lock:${userId}:${route}:${idempotencyKey}`;
    let acquiredLock = true;
    try {
      const redis = getRedisClient();
      const result = await redis.set(lockKey, '1', 'EX', 30, 'NX');
      acquiredLock = result === 'OK';
    } catch {
      acquiredLock = true;
    }

    if (!acquiredLock) {
      next(new ConflictError('An identical request with this Idempotency-Key is in progress'));
      return;
    }

    const originalJson = res.json.bind(res);
    let capturedBody: unknown;

    res.json = ((body: unknown) => {
      capturedBody = body;
      return originalJson(body);
    }) as Response['json'];

    res.on('finish', () => {
      void (async () => {
        try {
          if (res.statusCode < 500 && capturedBody !== undefined) {
            await prisma.idempotencyKey.upsert({
              where: { key_userId_route: { key: idempotencyKey, userId, route } },
              update: {
                requestHash,
                responseStatus: res.statusCode,
                responseBody: capturedBody as object,
                expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
              },
              create: {
                key: idempotencyKey,
                userId,
                route,
                requestHash,
                responseStatus: res.statusCode,
                responseBody: capturedBody as object,
                expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL_MS),
              },
            });
          }
        } finally {
          try {
            const redis = getRedisClient();
            await redis.del(lockKey);
          } catch {
            // ignore cleanup failures
          }
        }
      })();
    });

    next();
  };
}
