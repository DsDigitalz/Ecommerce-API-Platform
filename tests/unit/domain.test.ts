import { calculatePercentageDiscount, formatMinorToMajor } from '../../src/common/utils/money';
import { calculateDiscountAmount } from '../../src/modules/cart/cart.service';
import { calculateDeliveryFee } from '../../src/modules/shipping/shipping.service';
import { canTransitionOrderStatus } from '../../src/modules/orders/orders.service';
import { DeliveryMethod, DiscountType, OrderStatus } from '@prisma/client';

describe('Domain Calculators & State Machine', () => {
  describe('money utilities', () => {
    it('calculates percentage discount accurately in integer minor units', () => {
      expect(calculatePercentageDiscount(100000, 10)).toBe(10000);
      expect(calculatePercentageDiscount(100000, 150)).toBe(100000);
      expect(calculatePercentageDiscount(0, 10)).toBe(0);
    });

    it('formats minor units to major currency string', () => {
      expect(formatMinorToMajor(8500000, 'NGN')).toBe('NGN 85000.00');
    });
  });

  describe('discount engine', () => {
    const baseDiscount = {
      type: DiscountType.PERCENTAGE,
      value: 15,
      minOrderMinor: 500000,
      isActive: true,
      startsAt: null,
      expiresAt: null,
      maxUses: 10,
      usedCount: 2,
    };

    it('computes percentage discount when criteria are met', () => {
      expect(calculateDiscountAmount(1000000, baseDiscount)).toBe(150000);
    });

    it('computes fixed discount capped at subtotal', () => {
      expect(
        calculateDiscountAmount(400000, {
          ...baseDiscount,
          type: DiscountType.FIXED,
          value: 600000,
          minOrderMinor: 0,
        })
      ).toBe(400000);
    });

    it('rejects expired or minimum-unmet discount codes', () => {
      expect(() => calculateDiscountAmount(200000, baseDiscount)).toThrow(
        /Minimum order amount/
      );
      expect(() =>
        calculateDiscountAmount(1000000, {
          ...baseDiscount,
          expiresAt: new Date(Date.now() - 1000),
        })
      ).toThrow(/expired/i);
    });
  });

  describe('shipping fee calculator', () => {
    it('computes metro vs non-metro delivery fees', () => {
      const lagosStandard = calculateDeliveryFee({
        method: DeliveryMethod.STANDARD,
        totalWeightGrams: 1000,
        state: 'Lagos',
      });
      const kanoStandard = calculateDeliveryFee({
        method: DeliveryMethod.STANDARD,
        totalWeightGrams: 2500,
        state: 'Kano',
      });
      expect(lagosStandard.feeMinor).toBe(250000);
      expect(kanoStandard.feeMinor).toBe(250000 + 2 * 50000 + 150000);
    });

    it('restricts SAME_DAY delivery to Lagos and Abuja', () => {
      expect(() =>
        calculateDeliveryFee({
          method: DeliveryMethod.SAME_DAY,
          totalWeightGrams: 500,
          state: 'Enugu',
        })
      ).toThrow(/Same-day delivery/);
    });
  });

  describe('order status transitions', () => {
    it('allows valid transitions and blocks invalid ones', () => {
      expect(canTransitionOrderStatus(OrderStatus.PENDING_PAYMENT, OrderStatus.CONFIRMED)).toBe(true);
      expect(canTransitionOrderStatus(OrderStatus.DELIVERED, OrderStatus.CANCELLED)).toBe(false);
      expect(canTransitionOrderStatus(OrderStatus.CANCELLED, OrderStatus.CONFIRMED)).toBe(false);
    });
  });
});
