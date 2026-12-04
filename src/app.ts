import path from 'node:path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { env } from './config/env';
import { prisma } from './config/prisma';
import { getRedisClient } from './config/redis';
import { buildOpenApiDocument } from './config/swagger';
import { logger } from './common/utils/logger';
import { requestContext } from './common/middleware/requestContext';
import { rateLimit } from './common/middleware/rateLimit';
import { errorHandler } from './common/middleware/errorHandler';
import { NotFoundError } from './common/errors/AppError';
import { authRouter } from './modules/auth/auth.routes';
import { usersRouter } from './modules/users/users.routes';
import { categoriesRouter } from './modules/categories/categories.routes';
import { productsRouter } from './modules/products/products.routes';
import { cartRouter } from './modules/cart/cart.routes';
import { ordersRouter } from './modules/orders/orders.routes';
import { paymentsRouter, webhooksRouter } from './modules/payments/payment.routes';
import { inventoryRouter } from './modules/inventory/inventory.routes';
import { shippingRouter } from './modules/shipping/shipping.routes';
import { adminRouter } from './modules/admin/admin.routes';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(requestContext);
  app.use(helmet());
  app.use(
    cors({
      origin: env.CORS_ORIGIN === '*' ? true : env.CORS_ORIGIN.split(','),
      credentials: true,
    })
  );
  app.use(compression());

  if (env.NODE_ENV !== 'test') {
    app.use(pinoHttp({ logger }));
  }

  // Capture rawBody for HMAC webhook signature verification
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as express.Request).rawBody = buf;
      },
    })
  );

  // Serve uploaded product images
  app.use('/uploads', express.static(path.resolve(process.cwd(), env.UPLOAD_DIR)));

  // Root welcome & service metadata
  app.get('/', (_req, res) => {
    res.json({
      success: true,
      service: 'CommerceX — Enterprise E-commerce API Platform',
      version: 'v1',
      docs: '/api/docs',
      openApiSpec: '/api/docs.json',
      health: '/health',
      ready: '/ready',
    });
  });

  // Health & Readiness
  app.get('/health', (_req, res) => {
    res.json({ status: 'ok', service: 'commercex-api', timestamp: new Date().toISOString() });
  });

  app.get('/ready', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      const redis = getRedisClient();
      await redis.ping();
      res.json({ status: 'ready', postgres: 'up', redis: 'up' });
    } catch {
      res.status(503).json({ status: 'degraded' });
    }
  });

  // Swagger OpenAPI docs
  const openApiDoc = buildOpenApiDocument();
  app.get('/api/docs.json', (_req, res) => res.json(openApiDoc));
  app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(openApiDoc));

  // Global rate limiter for v1 API (skip webhooks)
  const apiLimiter = rateLimit({
    keyPrefix: 'global',
    windowSeconds: 60,
    maxRequests: 120,
  });

  const v1 = express.Router();
  v1.use('/webhooks', webhooksRouter);
  v1.use(apiLimiter);
  v1.use('/auth', authRouter);
  v1.use('/users', usersRouter);
  v1.use('/categories', categoriesRouter);
  v1.use('/products', productsRouter);
  v1.use('/cart', cartRouter);
  v1.use('/orders', ordersRouter);
  v1.use('/payments', paymentsRouter);
  v1.use('/inventory', inventoryRouter);
  v1.use('/shipping', shippingRouter);
  v1.use('/admin', adminRouter);

  app.use('/api/v1', v1);

  app.use((_req, _res, next) => {
    next(new NotFoundError('Endpoint not found'));
  });

  app.use(errorHandler);
  return app;
}
