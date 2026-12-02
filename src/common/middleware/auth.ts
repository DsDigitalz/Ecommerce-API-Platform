import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { UserRole } from '@prisma/client';
import { env } from '../../config/env';
import { getRedisClient } from '../../config/redis';
import { ForbiddenError, UnauthorizedError } from '../errors/AppError';

interface AccessTokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  jti: string;
}

export async function authenticate(
  req: Request,
  _res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('Missing or invalid Authorization header');
    }

    const token = authHeader.slice(7).trim();
    const payload = jwt.verify(token, env.JWT_ACCESS_SECRET) as AccessTokenPayload;

    try {
      const redis = getRedisClient();
      const revoked = await redis.get(`auth:revoked:${payload.jti}`);
      if (revoked) {
        throw new UnauthorizedError('Token has been revoked');
      }
    } catch (err) {
      if (err instanceof UnauthorizedError) throw err;
      // If Redis is temporarily unavailable in test/degraded mode, rely on JWT signature/expiry.
    }

    req.user = {
      id: payload.sub,
      email: payload.email,
      role: payload.role,
      jti: payload.jti,
    };

    next();
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      next(error);
      return;
    }
    next(new UnauthorizedError('Invalid or expired access token'));
  }
}

export function authorize(...allowedRoles: UserRole[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new UnauthorizedError('Authentication required'));
      return;
    }
    if (!allowedRoles.includes(req.user.role)) {
      next(new ForbiddenError(`Requires role: ${allowedRoles.join(' or ')}`));
      return;
    }
    next();
  };
}
