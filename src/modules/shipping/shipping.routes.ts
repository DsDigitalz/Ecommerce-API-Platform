import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { DeliveryMethod, ShipmentStatus, UserRole } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { authenticate, authorize } from '../../common/middleware/auth';
import { validate } from '../../common/middleware/validate';
import { asyncHandler } from '../../common/utils/asyncHandler';
import { ForbiddenError, NotFoundError } from '../../common/errors/AppError';
import { calculateDeliveryFee, updateShipmentStatus } from './shipping.service';

export const shippingRouter = Router();

const addressSchema = z.object({
  label: z.string().max(50).optional(),
  fullName: z.string().min(2).max(120),
  phone: z.string().min(6).max(20),
  addressLine1: z.string().min(4).max(255),
  addressLine2: z.string().max(255).optional(),
  city: z.string().min(2).max(80),
  state: z.string().min(2).max(80),
  country: z.string().length(2).default('NG'),
  postalCode: z.string().max(20).optional(),
  isDefault: z.boolean().default(false),
});

const quoteSchema = z.object({
  method: z.nativeEnum(DeliveryMethod),
  totalWeightGrams: z.number().int().positive().default(1000),
  state: z.string().min(2).max(80),
});

const updateShipmentSchema = z.object({
  status: z.nativeEnum(ShipmentStatus),
  note: z.string().max(255).optional(),
  location: z.string().max(120).optional(),
});

shippingRouter.get(
  '/addresses',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const addresses = await prisma.shippingAddress.findMany({
      where: { userId: req.user!.id },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });
    res.json({ success: true, data: addresses });
  })
);

shippingRouter.post(
  '/addresses',
  authenticate,
  validate({ body: addressSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const address = await prisma.$transaction(async (tx) => {
      if (req.body.isDefault) {
        await tx.shippingAddress.updateMany({
          where: { userId: req.user!.id, isDefault: true },
          data: { isDefault: false },
        });
      }
      return tx.shippingAddress.create({
        data: { userId: req.user!.id, ...req.body },
      });
    });
    res.status(201).json({ success: true, data: address });
  })
);

shippingRouter.patch(
  '/addresses/:id',
  authenticate,
  validate({ body: addressSchema.partial() }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const existing = await prisma.shippingAddress.findUnique({ where: { id } });
    if (!existing || existing.userId !== req.user!.id) {
      throw new NotFoundError('Shipping address not found');
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (req.body.isDefault) {
        await tx.shippingAddress.updateMany({
          where: { userId: req.user!.id, isDefault: true },
          data: { isDefault: false },
        });
      }
      return tx.shippingAddress.update({
        where: { id },
        data: req.body,
      });
    });
    res.json({ success: true, data: updated });
  })
);

shippingRouter.delete(
  '/addresses/:id',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const existing = await prisma.shippingAddress.findUnique({ where: { id } });
    if (!existing || existing.userId !== req.user!.id) {
      throw new NotFoundError('Shipping address not found');
    }
    await prisma.shippingAddress.delete({ where: { id } });
    res.status(204).send();
  })
);

shippingRouter.post(
  '/quote',
  validate({ body: quoteSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const quote = calculateDeliveryFee(req.body);
    res.json({ success: true, data: quote });
  })
);

shippingRouter.patch(
  '/orders/:orderId/shipment',
  authenticate,
  authorize(UserRole.ADMIN, UserRole.SELLER),
  validate({ body: updateShipmentSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const shipment = await updateShipmentStatus(
      String(req.params.orderId),
      req.body.status,
      req.body.note,
      req.body.location
    );
    res.json({ success: true, data: shipment });
  })
);

shippingRouter.get(
  '/orders/:orderId/tracking',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const orderId = String(req.params.orderId);
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: { shipment: true },
    });
    if (!order) throw new NotFoundError('Order not found');
    if (req.user!.role === UserRole.CUSTOMER && order.userId !== req.user!.id) {
      throw new ForbiddenError('Access denied');
    }
    res.json({ success: true, data: order.shipment });
  })
);
