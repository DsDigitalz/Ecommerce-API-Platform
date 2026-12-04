import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { UserRole } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { env } from '../../config/env';
import { authenticate, authorize } from '../../common/middleware/auth';
import { validate } from '../../common/middleware/validate';
import { productImageUpload } from '../../common/middleware/upload';
import { asyncHandler } from '../../common/utils/asyncHandler';
import { invalidateNamespace } from '../../common/utils/cache';
import { auditFromRequest } from '../../common/utils/audit';
import { BadRequestError, NotFoundError } from '../../common/errors/AppError';
import { buildPaginationMeta, paginationQuerySchema } from '../../common/utils/pagination';
import {
  createProductSchema,
  createReviewSchema,
  productListQuerySchema,
  updateProductSchema,
  updateVariantSchema,
  variantInputSchema,
} from './products.schema';
import {
  addProductReview,
  assertProductOwnership,
  createProduct,
  getProductDetail,
  listProducts,
} from './products.service';

export const productsRouter = Router();

productsRouter.get(
  '/',
  validate({ query: productListQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const query = req.query as unknown as {
      page: number;
      limit: number;
      q?: string;
      categoryId?: string;
      brand?: string;
      minPriceMinor?: number;
      maxPriceMinor?: number;
      inStock?: boolean;
      sort: 'newest' | 'price_asc' | 'price_desc' | 'rating';
    };
    const { data, cacheHit } = await listProducts(query);
    res.setHeader('X-Cache', cacheHit ? 'HIT' : 'MISS');
    res.json({ success: true, data: data.items, meta: data.meta });
  })
);

productsRouter.get(
  '/:idOrSlug',
  asyncHandler(async (req: Request, res: Response) => {
    const { data, cacheHit } = await getProductDetail(String(req.params.idOrSlug));
    res.setHeader('X-Cache', cacheHit ? 'HIT' : 'MISS');
    res.json({ success: true, data });
  })
);

productsRouter.post(
  '/',
  authenticate,
  authorize(UserRole.SELLER, UserRole.ADMIN),
  validate({ body: createProductSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const product = await createProduct(req.user!.id, req.body);
    await auditFromRequest(req, 'PRODUCT_CREATED', 'Product', product.id);
    res.status(201).json({ success: true, data: product });
  })
);

productsRouter.patch(
  '/:id',
  authenticate,
  authorize(UserRole.SELLER, UserRole.ADMIN),
  validate({ body: updateProductSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    await assertProductOwnership(id, req.user!.id, req.user!.role);
    const updated = await prisma.product.update({
      where: { id },
      data: req.body,
      include: { variants: true, images: true },
    });
    await invalidateNamespace('products');
    await auditFromRequest(req, 'PRODUCT_UPDATED', 'Product', id);
    res.json({ success: true, data: updated });
  })
);

productsRouter.post(
  '/:id/variants',
  authenticate,
  authorize(UserRole.SELLER, UserRole.ADMIN),
  validate({ body: variantInputSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const productId = String(req.params.id);
    await assertProductOwnership(productId, req.user!.id, req.user!.role);
    const variant = await prisma.productVariant.create({
      data: {
        productId,
        ...req.body,
      },
    });
    await invalidateNamespace('products');
    res.status(201).json({ success: true, data: variant });
  })
);

productsRouter.patch(
  '/:id/variants/:variantId',
  authenticate,
  authorize(UserRole.SELLER, UserRole.ADMIN),
  validate({ body: updateVariantSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const productId = String(req.params.id);
    const variantId = String(req.params.variantId);
    await assertProductOwnership(productId, req.user!.id, req.user!.role);

    const existing = await prisma.productVariant.findFirst({
      where: { id: variantId, productId },
    });
    if (!existing) throw new NotFoundError('Product variant not found');

    const updated = await prisma.productVariant.update({
      where: { id: variantId },
      data: req.body,
    });
    await invalidateNamespace('products');
    res.json({ success: true, data: updated });
  })
);

productsRouter.delete(
  '/:id/variants/:variantId',
  authenticate,
  authorize(UserRole.SELLER, UserRole.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const productId = String(req.params.id);
    const variantId = String(req.params.variantId);
    await assertProductOwnership(productId, req.user!.id, req.user!.role);

    const existing = await prisma.productVariant.findFirst({
      where: { id: variantId, productId },
    });
    if (!existing) throw new NotFoundError('Product variant not found');

    await prisma.productVariant.update({
      where: { id: variantId },
      data: { isActive: false },
    });
    await invalidateNamespace('products');
    res.status(204).send();
  })
);

productsRouter.delete(
  '/:id',
  authenticate,
  authorize(UserRole.SELLER, UserRole.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    await assertProductOwnership(id, req.user!.id, req.user!.role);
    await prisma.product.update({ where: { id }, data: { isActive: false } });
    await invalidateNamespace('products');
    await auditFromRequest(req, 'PRODUCT_DEACTIVATED', 'Product', id);
    res.status(204).send();
  })
);

productsRouter.post(
  '/:id/images',
  authenticate,
  authorize(UserRole.SELLER, UserRole.ADMIN),
  productImageUpload.single('image'),
  asyncHandler(async (req: Request, res: Response) => {
    const productId = String(req.params.id);
    await assertProductOwnership(productId, req.user!.id, req.user!.role);

    let url = req.body?.url as string | undefined;
    if (req.file) {
      url = `${env.APP_URL}/uploads/${req.file.filename}`;
    }

    if (!url || !z.string().url().safeParse(url).success) {
      throw new BadRequestError('Provide an image file upload or a valid image URL');
    }

    const isPrimary = req.body?.isPrimary === true || req.body?.isPrimary === 'true';
    const image = await prisma.$transaction(async (tx) => {
      if (isPrimary) {
        await tx.productImage.updateMany({
          where: { productId, isPrimary: true },
          data: { isPrimary: false },
        });
      }
      const count = await tx.productImage.count({ where: { productId } });
      return tx.productImage.create({
        data: {
          productId,
          url,
          altText: typeof req.body?.altText === 'string' ? req.body.altText : undefined,
          isPrimary: isPrimary || count === 0,
          sortOrder: count,
        },
      });
    });

    await invalidateNamespace('products');
    res.status(201).json({ success: true, data: image });
  })
);

productsRouter.delete(
  '/:id/images/:imageId',
  authenticate,
  authorize(UserRole.SELLER, UserRole.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const productId = String(req.params.id);
    const imageId = String(req.params.imageId);
    await assertProductOwnership(productId, req.user!.id, req.user!.role);

    const existing = await prisma.productImage.findFirst({
      where: { id: imageId, productId },
    });
    if (!existing) throw new NotFoundError('Product image not found');

    await prisma.productImage.delete({ where: { id: imageId } });
    await invalidateNamespace('products');
    res.status(204).send();
  })
);

productsRouter.get(
  '/:id/reviews',
  validate({ query: paginationQuerySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const productId = String(req.params.id);
    const { page, limit } = req.query as unknown as { page: number; limit: number };
    const where = { productId };
    const [total, reviews] = await Promise.all([
      prisma.review.count({ where }),
      prisma.review.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { user: { select: { id: true, firstName: true, lastName: true } } },
      }),
    ]);
    res.json({ success: true, data: reviews, meta: buildPaginationMeta(page, limit, total) });
  })
);

productsRouter.post(
  '/:id/reviews',
  authenticate,
  validate({ body: createReviewSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const review = await addProductReview(String(req.params.id), req.user!.id, req.body);
    res.status(201).json({ success: true, data: review });
  })
);
