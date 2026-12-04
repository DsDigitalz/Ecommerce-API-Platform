import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { DiscountType, UserRole } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { authenticate, authorize } from '../../common/middleware/auth';
import { validate } from '../../common/middleware/validate';
import { asyncHandler } from '../../common/utils/asyncHandler';
import {
  addItemToCart,
  applyDiscountToCart,
  getOrCreateCart,
  updateCartItemQuantity,
} from './cart.service';

export const cartRouter = Router();

const addItemSchema = z.object({
  variantId: z.string().uuid(),
  quantity: z.number().int().min(1).max(100),
});

const updateItemSchema = z.object({
  quantity: z.number().int().min(0).max(100),
});

const applyDiscountSchema = z.object({
  code: z.string().min(2).max(40),
});

const createDiscountSchema = z.object({
  code: z.string().min(2).max(40).toUpperCase(),
  description: z.string().max(255).optional(),
  type: z.nativeEnum(DiscountType),
  value: z.number().int().positive(),
  minOrderMinor: z.number().int().min(0).default(0),
  maxUses: z.number().int().positive().optional(),
  expiresAt: z.coerce.date().optional(),
});

cartRouter.get(
  '/',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const cart = await getOrCreateCart(req.user!.id);
    res.json({ success: true, data: cart });
  })
);

cartRouter.delete(
  '/',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const cart = await prisma.cart.findUnique({ where: { userId: req.user!.id } });
    if (cart) {
      await prisma.$transaction([
        prisma.cartItem.deleteMany({ where: { cartId: cart.id } }),
        prisma.cart.update({ where: { id: cart.id }, data: { discountCodeId: null } }),
      ]);
    }
    res.status(204).send();
  })
);

cartRouter.post(
  '/items',
  authenticate,
  validate({ body: addItemSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const cart = await addItemToCart(req.user!.id, req.body.variantId, req.body.quantity);
    res.status(201).json({ success: true, data: cart });
  })
);

cartRouter.patch(
  '/items/:itemId',
  authenticate,
  validate({ body: updateItemSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const cart = await updateCartItemQuantity(
      req.user!.id,
      String(req.params.itemId),
      req.body.quantity
    );
    res.json({ success: true, data: cart });
  })
);

cartRouter.delete(
  '/items/:itemId',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const cart = await updateCartItemQuantity(req.user!.id, String(req.params.itemId), 0);
    res.json({ success: true, data: cart });
  })
);

cartRouter.post(
  '/discount',
  authenticate,
  validate({ body: applyDiscountSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const cart = await applyDiscountToCart(req.user!.id, req.body.code);
    res.json({ success: true, data: cart });
  })
);

cartRouter.delete(
  '/discount',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    await prisma.cart.updateMany({
      where: { userId: req.user!.id },
      data: { discountCodeId: null },
    });
    const cart = await getOrCreateCart(req.user!.id);
    res.json({ success: true, data: cart });
  })
);

cartRouter.get(
  '/discounts',
  authenticate,
  authorize(UserRole.ADMIN),
  asyncHandler(async (_req: Request, res: Response) => {
    const discounts = await prisma.discountCode.findMany({
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: discounts });
  })
);

cartRouter.post(
  '/discounts',
  authenticate,
  authorize(UserRole.ADMIN),
  validate({ body: createDiscountSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const discount = await prisma.discountCode.create({ data: req.body });
    res.status(201).json({ success: true, data: discount });
  })
);

cartRouter.delete(
  '/discounts/:id',
  authenticate,
  authorize(UserRole.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    await prisma.discountCode.update({
      where: { id: String(req.params.id) },
      data: { isActive: false },
    });
    res.status(204).send();
  })
);
