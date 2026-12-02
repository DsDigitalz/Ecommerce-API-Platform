import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { UserRole } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { authenticate, authorize } from '../../common/middleware/auth';
import { validate } from '../../common/middleware/validate';
import { asyncHandler } from '../../common/utils/asyncHandler';
import { cacheAside, invalidateNamespace } from '../../common/utils/cache';
import { slugify } from '../../common/utils/crypto';
import { ConflictError, NotFoundError } from '../../common/errors/AppError';
import { auditFromRequest } from '../../common/utils/audit';

export const categoriesRouter = Router();

const createCategorySchema = z.object({
  name: z.string().min(2).max(100),
  description: z.string().max(500).optional(),
  parentId: z.string().uuid().optional(),
});

const updateCategorySchema = createCategorySchema.partial();

categoriesRouter.get(
  '/',
  asyncHandler(async (_req: Request, res: Response) => {
    const { data, cacheHit } = await cacheAside('categories', 'all', 300, () =>
      prisma.category.findMany({
        orderBy: { name: 'asc' },
        include: {
          children: { orderBy: { name: 'asc' } },
          _count: { select: { products: true } },
        },
      })
    );
    res.setHeader('X-Cache', cacheHit ? 'HIT' : 'MISS');
    res.json({ success: true, data });
  })
);

categoriesRouter.get(
  '/:idOrSlug',
  asyncHandler(async (req: Request, res: Response) => {
    const param = String(req.params.idOrSlug);
    const category = await prisma.category.findFirst({
      where: { OR: [{ id: param }, { slug: param }] },
      include: { children: true, parent: true },
    });
    if (!category) throw new NotFoundError('Category not found');
    res.json({ success: true, data: category });
  })
);

categoriesRouter.post(
  '/',
  authenticate,
  authorize(UserRole.ADMIN),
  validate({ body: createCategorySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const slug = slugify(req.body.name);
    const existing = await prisma.category.findUnique({ where: { slug } });
    if (existing) throw new ConflictError('Category with this slug already exists');

    if (req.body.parentId) {
      const parent = await prisma.category.findUnique({ where: { id: req.body.parentId } });
      if (!parent) throw new NotFoundError('Parent category not found');
    }

    const category = await prisma.category.create({
      data: {
        name: req.body.name,
        slug,
        description: req.body.description,
        parentId: req.body.parentId,
      },
    });
    await invalidateNamespace('categories');
    await invalidateNamespace('products');
    await auditFromRequest(req, 'CATEGORY_CREATED', 'Category', category.id);
    res.status(201).json({ success: true, data: category });
  })
);

categoriesRouter.patch(
  '/:id',
  authenticate,
  authorize(UserRole.ADMIN),
  validate({ body: updateCategorySchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    const data: Record<string, unknown> = { ...req.body };
    if (req.body.name) {
      data.slug = slugify(req.body.name);
    }
    const updated = await prisma.category.update({ where: { id }, data });
    await invalidateNamespace('categories');
    await invalidateNamespace('products');
    await auditFromRequest(req, 'CATEGORY_UPDATED', 'Category', id);
    res.json({ success: true, data: updated });
  })
);

categoriesRouter.delete(
  '/:id',
  authenticate,
  authorize(UserRole.ADMIN),
  asyncHandler(async (req: Request, res: Response) => {
    const id = String(req.params.id);
    await prisma.category.delete({ where: { id } });
    await invalidateNamespace('categories');
    await invalidateNamespace('products');
    await auditFromRequest(req, 'CATEGORY_DELETED', 'Category', id);
    res.status(204).send();
  })
);
