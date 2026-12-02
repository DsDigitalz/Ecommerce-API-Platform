import { OrderStatus, Prisma, UserRole } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { cacheAside, invalidateNamespace } from '../../common/utils/cache';
import { slugify } from '../../common/utils/crypto';
import { buildPaginationMeta } from '../../common/utils/pagination';
import { ConflictError, ForbiddenError, NotFoundError } from '../../common/errors/AppError';

export async function listProducts(query: {
  page: number;
  limit: number;
  q?: string;
  categoryId?: string;
  brand?: string;
  minPriceMinor?: number;
  maxPriceMinor?: number;
  inStock?: boolean;
  sort: 'newest' | 'price_asc' | 'price_desc' | 'rating';
}) {
  return cacheAside('products', query, 120, async () => {
    const where: Prisma.ProductWhereInput = {
      isActive: true,
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.brand ? { brand: { equals: query.brand, mode: 'insensitive' } } : {}),
      ...(query.q
        ? {
            OR: [
              { name: { contains: query.q, mode: 'insensitive' } },
              { description: { contains: query.q, mode: 'insensitive' } },
              { brand: { contains: query.q, mode: 'insensitive' } },
            ],
          }
        : {}),
      ...((query.minPriceMinor !== undefined ||
        query.maxPriceMinor !== undefined ||
        query.inStock) && {
        variants: {
          some: {
            isActive: true,
            ...(query.minPriceMinor !== undefined ? { priceMinor: { gte: query.minPriceMinor } } : {}),
            ...(query.maxPriceMinor !== undefined ? { priceMinor: { lte: query.maxPriceMinor } } : {}),
            ...(query.inStock ? { stockQuantity: { gt: 0 } } : {}),
          },
        },
      }),
    };

    const orderBy: Prisma.ProductOrderByWithRelationInput =
      query.sort === 'rating' ? { avgRating: 'desc' } : { createdAt: 'desc' };

    const [total, items] = await Promise.all([
      prisma.product.count({ where }),
      prisma.product.findMany({
        where,
        orderBy,
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          category: { select: { id: true, name: true, slug: true } },
          images: { orderBy: { sortOrder: 'asc' } },
          variants: { where: { isActive: true }, orderBy: { priceMinor: 'asc' } },
        },
      }),
    ]);

    if (query.sort === 'price_asc' || query.sort === 'price_desc') {
      items.sort((a, b) => {
        const minA = a.variants[0]?.priceMinor ?? 0;
        const minB = b.variants[0]?.priceMinor ?? 0;
        return query.sort === 'price_asc' ? minA - minB : minB - minA;
      });
    }

    return {
      items,
      meta: buildPaginationMeta(query.page, query.limit, total),
    };
  });
}

export async function getProductDetail(idOrSlug: string) {
  return cacheAside('products', { idOrSlug }, 180, async () => {
    const product = await prisma.product.findFirst({
      where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }] },
      include: {
        category: true,
        seller: { select: { id: true, firstName: true, lastName: true } },
        images: { orderBy: { sortOrder: 'asc' } },
        variants: { where: { isActive: true } },
        reviews: {
          orderBy: { createdAt: 'desc' },
          take: 20,
          include: { user: { select: { id: true, firstName: true, lastName: true } } },
        },
      },
    });
    if (!product) throw new NotFoundError('Product not found');
    return product;
  });
}

export async function createProduct(
  sellerId: string,
  input: {
    categoryId: string;
    name: string;
    description: string;
    brand?: string;
    variants: Array<{
      sku: string;
      name: string;
      attributes: Record<string, string | number | boolean>;
      priceMinor: number;
      weightGrams: number;
      stockQuantity: number;
      lowStockThreshold: number;
    }>;
    images?: Array<{ url: string; altText?: string; isPrimary?: boolean }>;
  }
) {
  const category = await prisma.category.findUnique({ where: { id: input.categoryId } });
  if (!category) throw new NotFoundError('Category not found');

  const baseSlug = slugify(input.name);
  const existing = await prisma.product.findUnique({ where: { slug: baseSlug } });
  const slug = existing ? `${baseSlug}-${Date.now().toString(36)}` : baseSlug;

  const product = await prisma.product.create({
    data: {
      sellerId,
      categoryId: input.categoryId,
      name: input.name,
      slug,
      description: input.description,
      brand: input.brand,
      variants: {
        create: input.variants.map((v) => ({
          sku: v.sku,
          name: v.name,
          attributes: v.attributes as Prisma.InputJsonValue,
          priceMinor: v.priceMinor,
          weightGrams: v.weightGrams,
          stockQuantity: v.stockQuantity,
          lowStockThreshold: v.lowStockThreshold,
        })),
      },
      images: input.images
        ? {
            create: input.images.map((img, idx) => ({
              url: img.url,
              altText: img.altText,
              isPrimary: img.isPrimary ?? idx === 0,
              sortOrder: idx,
            })),
          }
        : undefined,
    },
    include: { variants: true, images: true, category: true },
  });

  await invalidateNamespace('products');
  return product;
}

export async function assertProductOwnership(productId: string, actorId: string, role: UserRole) {
  const product = await prisma.product.findUnique({ where: { id: productId } });
  if (!product) throw new NotFoundError('Product not found');
  if (role !== UserRole.ADMIN && product.sellerId !== actorId) {
    throw new ForbiddenError('You can only modify your own products');
  }
  return product;
}

export async function addProductReview(
  productId: string,
  userId: string,
  input: { rating: number; title?: string; comment?: string }
) {
  const product = await prisma.product.findUnique({ where: { id: productId } });
  if (!product) throw new NotFoundError('Product not found');

  const existingReview = await prisma.review.findUnique({
    where: { productId_userId: { productId, userId } },
  });
  if (existingReview) {
    throw new ConflictError('You have already reviewed this product');
  }

  const deliveredOrder = await prisma.orderItem.findFirst({
    where: {
      variant: { productId },
      order: {
        userId,
        status: { in: [OrderStatus.CONFIRMED, OrderStatus.DELIVERED, OrderStatus.SHIPPED] },
      },
    },
  });

  const review = await prisma.$transaction(async (tx) => {
    const created = await tx.review.create({
      data: {
        productId,
        userId,
        rating: input.rating,
        title: input.title,
        comment: input.comment,
        isVerifiedPurchase: Boolean(deliveredOrder),
      },
    });

    const stats = await tx.review.aggregate({
      where: { productId },
      _avg: { rating: true },
      _count: { rating: true },
    });

    await tx.product.update({
      where: { id: productId },
      data: {
        avgRating: Number((stats._avg.rating ?? 0).toFixed(2)),
        reviewCount: stats._count.rating,
      },
    });

    return created;
  });

  await invalidateNamespace('products');
  return review;
}
