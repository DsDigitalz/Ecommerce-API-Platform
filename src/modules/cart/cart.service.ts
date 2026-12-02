import { DiscountCode, DiscountType } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { BadRequestError, ConflictError, NotFoundError } from '../../common/errors/AppError';
import { calculatePercentageDiscount } from '../../common/utils/money';

export function calculateDiscountAmount(
  subtotalMinor: number,
  discount: Pick<DiscountCode, 'type' | 'value' | 'minOrderMinor' | 'isActive' | 'startsAt' | 'expiresAt' | 'maxUses' | 'usedCount'>
): number {
  const now = new Date();
  if (!discount.isActive) throw new BadRequestError('Discount code is inactive');
  if (discount.startsAt && discount.startsAt > now) {
    throw new BadRequestError('Discount code is not yet active');
  }
  if (discount.expiresAt && discount.expiresAt < now) {
    throw new BadRequestError('Discount code has expired');
  }
  if (discount.maxUses !== null && discount.usedCount >= discount.maxUses) {
    throw new BadRequestError('Discount code usage limit reached');
  }
  if (subtotalMinor < discount.minOrderMinor) {
    throw new BadRequestError(
      `Minimum order amount of ${discount.minOrderMinor} minor units required for this discount`
    );
  }

  if (discount.type === DiscountType.PERCENTAGE) {
    return calculatePercentageDiscount(subtotalMinor, discount.value);
  }
  return Math.min(subtotalMinor, discount.value);
}

export async function getOrCreateCart(userId: string) {
  let cart = await prisma.cart.findUnique({
    where: { userId },
    include: {
      discountCode: true,
      items: {
        orderBy: { createdAt: 'asc' },
        include: {
          variant: {
            include: {
              product: { select: { id: true, name: true, slug: true, isActive: true } },
            },
          },
        },
      },
    },
  });

  if (!cart) {
    cart = await prisma.cart.create({
      data: { userId },
      include: {
        discountCode: true,
        items: {
          include: {
            variant: {
              include: {
                product: { select: { id: true, name: true, slug: true, isActive: true } },
              },
            },
          },
        },
      },
    });
  }

  const subtotalMinor = cart.items.reduce(
    (sum, item) => sum + item.variant.priceMinor * item.quantity,
    0
  );

  let discountMinor = 0;
  if (cart.discountCode && subtotalMinor > 0) {
    try {
      discountMinor = calculateDiscountAmount(subtotalMinor, cart.discountCode);
    } catch {
      discountMinor = 0;
    }
  }

  return {
    ...cart,
    summary: {
      itemCount: cart.items.reduce((sum, i) => sum + i.quantity, 0),
      subtotalMinor,
      discountMinor,
      estimatedTotalMinor: Math.max(0, subtotalMinor - discountMinor),
    },
  };
}

export async function addItemToCart(userId: string, variantId: string, quantity: number) {
  const variant = await prisma.productVariant.findUnique({
    where: { id: variantId },
    include: { product: true },
  });
  if (!variant || !variant.isActive || !variant.product.isActive) {
    throw new NotFoundError('Product variant not found or unavailable');
  }

  const available = variant.stockQuantity - variant.reservedQuantity;
  const cart = await getOrCreateCart(userId);
  const existingItem = cart.items.find((i) => i.variantId === variantId);
  const desiredQty = (existingItem?.quantity ?? 0) + quantity;

  if (desiredQty > available) {
    throw new ConflictError(`Only ${available} unit(s) available for SKU ${variant.sku}`);
  }

  if (existingItem) {
    await prisma.cartItem.update({
      where: { id: existingItem.id },
      data: { quantity: desiredQty },
    });
  } else {
    await prisma.cartItem.create({
      data: { cartId: cart.id, variantId, quantity },
    });
  }

  return getOrCreateCart(userId);
}

export async function updateCartItemQuantity(userId: string, itemId: string, quantity: number) {
  const cart = await getOrCreateCart(userId);
  const item = cart.items.find((i) => i.id === itemId);
  if (!item) throw new NotFoundError('Cart item not found');

  if (quantity <= 0) {
    await prisma.cartItem.delete({ where: { id: itemId } });
    return getOrCreateCart(userId);
  }

  const available = item.variant.stockQuantity - item.variant.reservedQuantity;
  if (quantity > available) {
    throw new ConflictError(`Only ${available} unit(s) available for SKU ${item.variant.sku}`);
  }

  await prisma.cartItem.update({ where: { id: itemId }, data: { quantity } });
  return getOrCreateCart(userId);
}

export async function applyDiscountToCart(userId: string, code: string) {
  const discount = await prisma.discountCode.findUnique({
    where: { code: code.trim().toUpperCase() },
  });
  if (!discount) throw new NotFoundError('Discount code not found');

  const cart = await getOrCreateCart(userId);
  calculateDiscountAmount(cart.summary.subtotalMinor, discount);

  await prisma.cart.update({
    where: { id: cart.id },
    data: { discountCodeId: discount.id },
  });

  return getOrCreateCart(userId);
}
