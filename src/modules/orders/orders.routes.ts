import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { DeliveryMethod, OrderStatus, UserRole } from '@prisma/client';
import { authenticate, authorize } from '../../common/middleware/auth';
import { validate } from '../../common/middleware/validate';
import { requireIdempotencyKey } from '../../common/middleware/idempotency';
import { rateLimit } from '../../common/middleware/rateLimit';
import { asyncHandler } from '../../common/utils/asyncHandler';
import { paginationQuerySchema } from '../../common/utils/pagination';
import { auditFromRequest } from '../../common/utils/audit';
import {
  cancelOrder,
  checkoutFromCart,
  getOrderById,
  listSellerOrders,
  listUserOrders,
  refundOrder,
  updateOrderStatus,
} from './orders.service';

export const ordersRouter = Router();

const checkoutSchema = z.object({
  shippingAddressId: z.string().uuid(),
  deliveryMethod: z.nativeEnum(DeliveryMethod).default(DeliveryMethod.STANDARD),
  notes: z.string().max(500).optional(),
});

const updateStatusSchema = z.object({
  status: z.nativeEnum(OrderStatus),
});

const cancelSchema = z.object({
  reason: z.string().max(300).optional(),
});

const checkoutLimiter = rateLimit({
  keyPrefix: 'checkout',
  windowSeconds: 60,
  maxRequests: 20,
});

ordersRouter.post(
  '/checkout',
  authenticate,
  checkoutLimiter,
  requireIdempotencyKey(),
  validate({ body: checkoutSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const order = await checkoutFromCart(req.user!.id, req.body);
    await auditFromRequest(req, 'ORDER_CREATED', 'Order', order.id, {
      orderNumber: order.orderNumber,
      totalMinor: order.totalMinor,
    });
    res.status(201).json({ success: true, data: order });
  })
);

ordersRouter.get(
  '/',
  authenticate,
  validate({ query: paginationQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { page, limit } = req.query as unknown as { page: number; limit: number };
    const result = await listUserOrders(req.user!.id, page, limit);
    res.json({ success: true, data: result.items, meta: result.meta });
  })
);

ordersRouter.get(
  '/seller',
  authenticate,
  authorize(UserRole.SELLER, UserRole.ADMIN),
  validate({ query: paginationQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const { page, limit } = req.query as unknown as { page: number; limit: number };
    const result = await listSellerOrders(req.user!.id, page, limit);
    res.json({ success: true, data: result.items, meta: result.meta });
  })
);

ordersRouter.get(
  '/:id',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const order = await getOrderById(String(req.params.id), req.user!.id, req.user!.role);
    res.json({ success: true, data: order });
  })
);

ordersRouter.patch(
  '/:id/status',
  authenticate,
  authorize(UserRole.ADMIN, UserRole.SELLER),
  validate({ body: updateStatusSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const updated = await updateOrderStatus(id, req.body.status);
    await auditFromRequest(req, 'ORDER_STATUS_UPDATED', 'Order', id, {
      status: req.body.status,
    });
    res.json({ success: true, data: updated });
  })
);

ordersRouter.post(
  '/:id/cancel',
  authenticate,
  validate({ body: cancelSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const order = await cancelOrder(id, req.user!.id, req.user!.role, req.body.reason);
    await auditFromRequest(req, 'ORDER_CANCELLED', 'Order', id, {
      reason: req.body.reason,
    });
    res.json({ success: true, data: order });
  })
);

ordersRouter.post(
  '/:id/refund',
  authenticate,
  authorize(UserRole.ADMIN),
  requireIdempotencyKey(),
  validate({ body: cancelSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const order = await refundOrder(id, req.body.reason);
    await auditFromRequest(req, 'ORDER_REFUNDED', 'Order', id, {
      reason: req.body.reason,
    });
    res.json({ success: true, data: order });
  })
);
