import { z } from 'zod';
import { paginationQuerySchema } from '../../common/utils/pagination';

export const variantInputSchema = z.object({
  sku: z.string().min(2).max(64),
  name: z.string().min(1).max(120),
  attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  priceMinor: z.number().int().positive(),
  weightGrams: z.number().int().positive().default(500),
  stockQuantity: z.number().int().min(0).default(0),
  lowStockThreshold: z.number().int().min(0).default(5),
});

export const updateVariantSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  attributes: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional(),
  priceMinor: z.number().int().positive().optional(),
  weightGrams: z.number().int().positive().optional(),
  lowStockThreshold: z.number().int().min(0).optional(),
  isActive: z.boolean().optional(),
});

export const createProductSchema = z.object({
  categoryId: z.string().uuid(),
  name: z.string().min(2).max(180),
  description: z.string().min(5).max(5000),
  brand: z.string().max(100).optional(),
  variants: z.array(variantInputSchema).min(1),
  images: z
    .array(
      z.object({
        url: z.string().url(),
        altText: z.string().max(200).optional(),
        isPrimary: z.boolean().default(false),
      })
    )
    .optional(),
});

export const updateProductSchema = z.object({
  categoryId: z.string().uuid().optional(),
  name: z.string().min(2).max(180).optional(),
  description: z.string().min(5).max(5000).optional(),
  brand: z.string().max(100).optional(),
  isActive: z.boolean().optional(),
});

export const productListQuerySchema = paginationQuerySchema.extend({
  q: z.string().optional(),
  categoryId: z.string().uuid().optional(),
  brand: z.string().optional(),
  minPriceMinor: z.coerce.number().int().min(0).optional(),
  maxPriceMinor: z.coerce.number().int().min(0).optional(),
  inStock: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  sort: z.enum(['newest', 'price_asc', 'price_desc', 'rating']).default('newest'),
});

export const createReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  title: z.string().max(120).optional(),
  comment: z.string().max(2000).optional(),
});
