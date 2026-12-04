import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { OrderStatus, PaymentProvider, PaymentStatus, UserRole, WebhookStatus } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { authenticate, authorize } from '../../common/middleware/auth';
import { validate } from '../../common/middleware/validate';
import { asyncHandler } from '../../common/utils/asyncHandler';
import { buildPaginationMeta, paginationQuerySchema } from '../../common/utils/pagination';
import { auditFromRequest } from '../../common/utils/audit';
import { invalidateNamespace } from '../../common/utils/cache';
import { getEmailQueue, getInventoryQueue, getWebhookQueue } from '../../jobs/queues';

export const adminRouter = Router();

adminRouter.use(authenticate, authorize(UserRole.ADMIN));

const updateUserStatusSchema = z.object({
  isActive: z.boolean(),
  role: z.nativeEnum(UserRole).optional(),
});

const dateRangeQuerySchema = z.object({
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});

adminRouter.get(
  '/users',
  validate({ query: paginationQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { page, limit } = req.query as unknown as { page: number; limit: number };
    const [total, users] = await Promise.all([
      prisma.user.count(),
      prisma.user.findMany({
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
          isEmailVerified: true,
          isActive: true,
          createdAt: true,
        },
      }),
    ]);
    res.json({ success: true, data: users, meta: buildPaginationMeta(page, limit, total) });
  })
);

adminRouter.patch(
  '/users/:id/status',
  validate({ body: updateUserStatusSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const updated = await prisma.user.update({
      where: { id },
      data: req.body,
      select: { id: true, email: true, role: true, isActive: true },
    });
    await auditFromRequest(req, 'ADMIN_USER_UPDATED', 'User', id, req.body);
    res.json({ success: true, data: updated });
  })
);

const updateProductStatusSchema = z.object({
  isActive: z.boolean(),
});

adminRouter.patch(
  '/products/:id/status',
  validate({ body: updateProductStatusSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const updated = await prisma.product.update({
      where: { id },
      data: { isActive: req.body.isActive },
    });
    await invalidateNamespace('products');
    await auditFromRequest(req, 'ADMIN_PRODUCT_STATUS_UPDATED', 'Product', id, req.body);
    res.json({ success: true, data: updated });
  })
);

adminRouter.get(
  '/orders',
  validate({ query: paginationQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { page, limit } = req.query as unknown as { page: number; limit: number };
    const [total, orders] = await Promise.all([
      prisma.order.count(),
      prisma.order.findMany({
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          user: { select: { id: true, email: true, firstName: true, lastName: true } },
          payments: true,
          shipment: true,
        },
      }),
    ]);
    res.json({ success: true, data: orders, meta: buildPaginationMeta(page, limit, total) });
  })
);

adminRouter.get(
  '/analytics/sales',
  validate({ query: dateRangeQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { from, to } = req.query as unknown as { from?: Date; to?: Date };
    const createdAtFilter =
      from || to
        ? {
            createdAt: {
              ...(from ? { gte: from } : {}),
              ...(to ? { lte: to } : {}),
            },
          }
        : {};

    const [ordersByStatus, paidStats, topItems] = await Promise.all([
      prisma.order.groupBy({
        by: ['status'],
        where: createdAtFilter,
        _count: { id: true },
        _sum: { totalMinor: true },
      }),
      prisma.order.aggregate({
        where: {
          ...createdAtFilter,
          status: {
            in: [
              OrderStatus.CONFIRMED,
              OrderStatus.PROCESSING,
              OrderStatus.SHIPPED,
              OrderStatus.DELIVERED,
            ],
          },
        },
        _count: { id: true },
        _sum: { totalMinor: true },
        _avg: { totalMinor: true },
      }),
      prisma.orderItem.groupBy({
        by: ['sku', 'productName'],
        _sum: { quantity: true, totalMinor: true },
        orderBy: { _sum: { totalMinor: 'desc' } },
        take: 10,
      }),
    ]);

    res.json({
      success: true,
      data: {
        totalConfirmedOrders: paidStats._count.id,
        grossRevenueMinor: paidStats._sum.totalMinor ?? 0,
        averageOrderValueMinor: Math.round(paidStats._avg.totalMinor ?? 0),
        ordersByStatus,
        topSellingProducts: topItems,
      },
    });
  })
);

adminRouter.get(
  '/analytics/revenue',
  validate({ query: dateRangeQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { from, to } = req.query as unknown as { from?: Date; to?: Date };
    const createdAtFilter =
      from || to
        ? {
            createdAt: {
              ...(from ? { gte: from } : {}),
              ...(to ? { lte: to } : {}),
            },
          }
        : {};

    const [byProvider, refunded] = await Promise.all([
      prisma.payment.groupBy({
        by: ['provider'],
        where: { ...createdAtFilter, status: PaymentStatus.SUCCESS },
        _count: { id: true },
        _sum: { amountMinor: true },
      }),
      prisma.payment.aggregate({
        where: { ...createdAtFilter, status: PaymentStatus.REFUNDED },
        _count: { id: true },
        _sum: { amountMinor: true },
      }),
    ]);

    const totalCollectedMinor = byProvider.reduce(
      (sum, row) => sum + (row._sum.amountMinor ?? 0),
      0
    );
    const totalRefundedMinor = refunded._sum.amountMinor ?? 0;

    res.json({
      success: true,
      data: {
        totalCollectedMinor,
        totalRefundedMinor,
        netRevenueMinor: totalCollectedMinor - totalRefundedMinor,
        revenueByProvider: byProvider,
      },
    });
  })
);

adminRouter.get(
  '/inventory/overview',
  asyncHandler(async (_req: Request, res: Response) => {
    const variants = await prisma.productVariant.findMany({
      include: { product: { select: { id: true, name: true } } },
    });

    const totalSkus = variants.length;
    const outOfStock = variants.filter((v) => v.stockQuantity - v.reservedQuantity <= 0);
    const lowStock = variants.filter(
      (v) =>
        v.stockQuantity - v.reservedQuantity > 0 &&
        v.stockQuantity - v.reservedQuantity <= v.lowStockThreshold
    );

    res.json({
      success: true,
      data: {
        totalSkus,
        outOfStockCount: outOfStock.length,
        lowStockCount: lowStock.length,
        lowStockItems: lowStock,
        outOfStockItems: outOfStock,
      },
    });
  })
);

const webhookListQuerySchema = paginationQuerySchema.extend({
  provider: z.nativeEnum(PaymentProvider).optional(),
  status: z.nativeEnum(WebhookStatus).optional(),
});

adminRouter.get(
  '/audit-logs',
  validate({ query: paginationQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { page, limit } = req.query as unknown as { page: number; limit: number };
    const [total, logs] = await Promise.all([
      prisma.auditLog.count(),
      prisma.auditLog.findMany({
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    res.json({ success: true, data: logs, meta: buildPaginationMeta(page, limit, total) });
  })
);

adminRouter.get(
  '/webhooks',
  validate({ query: webhookListQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { page, limit, provider, status } = req.query as unknown as {
      page: number;
      limit: number;
      provider?: PaymentProvider;
      status?: WebhookStatus;
    };
    const where = {
      ...(provider ? { provider } : {}),
      ...(status ? { status } : {}),
    };
    const [total, events] = await Promise.all([
      prisma.webhookEvent.count({ where }),
      prisma.webhookEvent.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    res.json({ success: true, data: events, meta: buildPaginationMeta(page, limit, total) });
  })
);

adminRouter.get(
  '/queues/health',
  asyncHandler(async (_req: Request, res: Response) => {
    const queues = [
      { name: 'email', queue: getEmailQueue() },
      { name: 'inventory', queue: getInventoryQueue() },
      { name: 'webhooks', queue: getWebhookQueue() },
    ];

    const stats = await Promise.all(
      queues.map(async ({ name, queue }) => {
        try {
          const counts = await queue.getJobCounts(
            'waiting',
            'active',
            'completed',
            'failed',
            'delayed'
          );
          return { name, status: 'up', counts };
        } catch {
          return { name, status: 'unavailable', counts: null };
        }
      })
    );

    res.json({ success: true, data: stats });
  })
);
