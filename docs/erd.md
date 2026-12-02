# CommerceX Database Entity-Relationship Diagram

```mermaid
erDiagram
    User ||--o{ RefreshToken : owns
    User ||--o{ VerificationToken : requests
    User ||--o{ Product : sells
    User ||--o{ Review : writes
    User ||--o| Cart : has
    User ||--o{ Order : places
    User ||--o{ ShippingAddress : saves
    User ||--o{ AuditLog : triggers

    Category ||--o{ Category : parent_of
    Category ||--o{ Product : contains

    Product ||--o{ ProductVariant : has
    Product ||--o{ ProductImage : displays
    Product ||--o{ Review : receives

    ProductVariant ||--o{ CartItem : added_to
    ProductVariant ||--o{ OrderItem : ordered_in
    ProductVariant ||--o{ InventoryReservation : reserved_for

    Cart ||--o{ CartItem : contains
    Cart }o--o| DiscountCode : applies

    Order ||--o{ OrderItem : comprises
    Order ||--o{ Payment : paid_by
    Order ||--o| Shipment : fulfilled_by
    Order }o--o| DiscountCode : used
    Order ||--o{ InventoryReservation : locks
```

## PostgreSQL Integrity & Concurrency Constraints
Defined in [enterprise_constraints.sql](../../prisma/sql/enterprise_constraints.sql):
- `uq_one_successful_payment_per_order`: Partial unique index ensuring at most one `SUCCESS` payment per order.
- `chk_variant_stock_non_negative`: Check constraint preventing negative stock or `reservedQuantity > stockQuantity`.
- `chk_review_rating_range`: Check constraint enforcing ratings between `1` and `5`.
