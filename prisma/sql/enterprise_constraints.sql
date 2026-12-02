-- Enterprise PostgreSQL constraints applied after initial Prisma schema migration.
-- 1. Enforce at most ONE successful payment per order to eliminate duplicate payment races.
CREATE UNIQUE INDEX IF NOT EXISTS uq_one_successful_payment_per_order
  ON "Payment" ("orderId")
  WHERE status = 'SUCCESS';

-- 2. Enforce non-negative inventory and prevent reservedQuantity from exceeding stockQuantity.
ALTER TABLE "ProductVariant"
  DROP CONSTRAINT IF EXISTS chk_variant_stock_non_negative,
  ADD CONSTRAINT chk_variant_stock_non_negative
    CHECK ("stockQuantity" >= 0 AND "reservedQuantity" >= 0 AND "reservedQuantity" <= "stockQuantity");

-- 3. Enforce valid review rating range (1 to 5).
ALTER TABLE "Review"
  DROP CONSTRAINT IF EXISTS chk_review_rating_range,
  ADD CONSTRAINT chk_review_rating_range
    CHECK (rating >= 1 AND rating <= 5);
