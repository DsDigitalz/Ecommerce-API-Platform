import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { ReservationStatus, UserRole } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { authenticate, authorize } from '../../common/middleware/auth';
import { validate } from '../../common/middleware/validate';
import { asyncHandler } from '../../common/utils/asyncHandler';
import { auditFromRequest } from '../../common/utils/audit';
import { adjustVariantStock } from './inventory.service';

export const inventoryRouter = Router();

const adjustStockSchema = z.object({
  delta: z.number().int().refine((n) => n !== 0, 'Delta must be non-zero'),
  reason: z.string().max(255).optional(),
});

inventoryRouter.get(
  '/low-stock',
  authenticate,
  authorize(UserRole.SELLER, UserRole.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const variants = await prisma.productVariant.findMany({
      where: {
        isActive: true,
        ...(req.user!.role === UserRole.SELLER ? { product: { sellerId: req.user!.id } } : {}),
      },
      include: {
        product: { select: { id: true, name: true, slug: true, sellerId: true } },
      },
    });

    const lowStock = variants
      .filter((v) => v.stockQuantity - v.reservedQuantity <= v.lowStockThreshold)
      .map((v) => ({
        ...v,
        availableStock: v.stockQuantity - v.reservedQuantity,
      }));

    res.json({ success: true, data: lowStock });
  })
);

inventoryRouter.patch(
  '/variants/:variantId/stock',
  authenticate,
  authorize(UserRole.SELLER, UserRole.ADMIN),
  validate({ body: adjustStockSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const variantId = String(req.params.variantId);
    const updated = await adjustVariantStock(variantId, req.body.delta);
    await auditFromRequest(req, 'STOCK_ADJUSTED', 'ProductVariant', variantId, {
      delta: req.body.delta,
      reason: req.body.reason,
    });
    res.json({ success: true, data: updated });
  })
);

inventoryRouter.get(
  '/reservations',
  authenticate,
  authorize(UserRole.ADMIN),
  asyncHandler(async (_req: Request, res: Response) => {
    const reservations = await prisma.inventoryReservation.findMany({
      where: { status: ReservationStatus.ACTIVE },
      orderBy: { expiresAt: 'asc' },
      include: {
        variant: { select: { sku: true, name: true } },
        order: { select: { orderNumber: true, status: true } },
      },
    });
    res.json({ success: true, data: reservations });
  })
);
