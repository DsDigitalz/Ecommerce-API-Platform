import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  extendZodWithOpenApi,
} from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';

extendZodWithOpenApi(z);

export function buildOpenApiDocument() {
  const registry = new OpenAPIRegistry();

  registry.registerComponent('securitySchemes', 'bearerAuth', {
    type: 'http',
    scheme: 'bearer',
    bearerFormat: 'JWT',
  });

  const errorSchema = registry.register(
    'ErrorResponse',
    z.object({
      success: z.literal(false),
      error: z.object({
        code: z.string(),
        message: z.string(),
        requestId: z.string().optional(),
      }),
    })
  );

  // 1. Auth
  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/register',
    tags: ['Authentication'],
    summary: 'Register a customer or seller account',
    request: {
      body: {
        content: {
          'application/json': {
            schema: z.object({
              email: z.string().email(),
              password: z.string().min(8),
              firstName: z.string(),
              lastName: z.string(),
              role: z.enum(['CUSTOMER', 'SELLER']).default('CUSTOMER'),
            }),
          },
        },
      },
    },
    responses: {
      201: { description: 'Account created with JWT tokens' },
      409: {
        description: 'Email already exists',
        content: { 'application/json': { schema: errorSchema } },
      },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/login',
    tags: ['Authentication'],
    summary: 'Login and obtain JWT access + refresh tokens',
    request: {
      body: {
        content: {
          'application/json': {
            schema: z.object({ email: z.string().email(), password: z.string() }),
          },
        },
      },
    },
    responses: {
      200: { description: 'Authenticated successfully' },
      401: { description: 'Invalid credentials' },
    },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/refresh',
    tags: ['Authentication'],
    summary: 'Rotate refresh token with reuse detection',
    request: {
      body: {
        content: { 'application/json': { schema: z.object({ refreshToken: z.string() }) } },
      },
    },
    responses: { 200: { description: 'New token pair issued' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/logout',
    tags: ['Authentication'],
    security: [{ bearerAuth: [] }],
    summary: 'Revoke current access token and refresh token',
    responses: { 200: { description: 'Logged out' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/verify-email',
    tags: ['Authentication'],
    summary: 'Verify email using verification token',
    request: {
      body: { content: { 'application/json': { schema: z.object({ token: z.string() }) } } },
    },
    responses: { 200: { description: 'Email verified' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/forgot-password',
    tags: ['Authentication'],
    summary: 'Request password reset token via BullMQ email queue',
    request: {
      body: { content: { 'application/json': { schema: z.object({ email: z.string().email() }) } } },
    },
    responses: { 200: { description: 'Reset instructions sent' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/auth/reset-password',
    tags: ['Authentication'],
    summary: 'Reset password using reset token',
    request: {
      body: {
        content: {
          'application/json': { schema: z.object({ token: z.string(), newPassword: z.string().min(8) }) },
        },
      },
    },
    responses: { 200: { description: 'Password reset' } },
  });

  // 2. Categories & Products
  registry.registerPath({
    method: 'get',
    path: '/api/v1/categories',
    tags: ['Catalog'],
    summary: 'List categories and subcategories (Redis cached)',
    responses: { 200: { description: 'Categories list' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/categories',
    tags: ['Catalog'],
    security: [{ bearerAuth: [] }],
    summary: 'Create category (Admin only)',
    responses: { 201: { description: 'Category created' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/products',
    tags: ['Catalog'],
    summary: 'Search, filter, sort, and paginate products (Redis cached)',
    responses: { 200: { description: 'Paginated products' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/products',
    tags: ['Catalog'],
    security: [{ bearerAuth: [] }],
    summary: 'Create product with variants and images (Seller/Admin)',
    responses: { 201: { description: 'Product created' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/products/{idOrSlug}',
    tags: ['Catalog'],
    summary: 'Get product details, variants, images, and reviews',
    responses: { 200: { description: 'Product details' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/products/{id}/images',
    tags: ['Catalog'],
    security: [{ bearerAuth: [] }],
    summary: 'Upload or attach product image (Seller/Admin)',
    responses: { 201: { description: 'Image attached to product' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/products/{id}/reviews',
    tags: ['Catalog'],
    security: [{ bearerAuth: [] }],
    summary: 'Add product review and recalculate aggregate rating',
    responses: { 201: { description: 'Review created' } },
  });

  // 3. Cart
  registry.registerPath({
    method: 'get',
    path: '/api/v1/cart',
    tags: ['Cart'],
    security: [{ bearerAuth: [] }],
    summary: 'Get persistent shopping cart and totals',
    responses: { 200: { description: 'Cart returned' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/cart/items',
    tags: ['Cart'],
    security: [{ bearerAuth: [] }],
    summary: 'Add product variant to cart with real-time stock validation',
    responses: { 201: { description: 'Item added to cart' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/cart/discount',
    tags: ['Cart'],
    security: [{ bearerAuth: [] }],
    summary: 'Apply discount code to cart',
    responses: { 200: { description: 'Discount applied' } },
  });

  // 4. Orders
  registry.registerPath({
    method: 'post',
    path: '/api/v1/orders/checkout',
    tags: ['Orders'],
    security: [{ bearerAuth: [] }],
    summary: 'Idempotent checkout with pessimistic stock reservation',
    request: {
      headers: z.object({ 'Idempotency-Key': z.string() }),
      body: {
        content: {
          'application/json': {
            schema: z.object({
              shippingAddressId: z.string().uuid(),
              deliveryMethod: z.enum(['STANDARD', 'EXPRESS', 'SAME_DAY']).default('STANDARD'),
              notes: z.string().optional(),
            }),
          },
        },
      },
    },
    responses: {
      201: { description: 'Order created and inventory reserved' },
      409: { description: 'Insufficient stock or concurrent idempotency conflict' },
    },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/orders',
    tags: ['Orders'],
    security: [{ bearerAuth: [] }],
    summary: 'List customer order history',
    responses: { 200: { description: 'Order history' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/orders/seller',
    tags: ['Orders'],
    security: [{ bearerAuth: [] }],
    summary: 'List orders containing seller products',
    responses: { 200: { description: 'Seller orders' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/orders/{id}/cancel',
    tags: ['Orders'],
    security: [{ bearerAuth: [] }],
    summary: 'Cancel order and release inventory reservation',
    responses: { 200: { description: 'Order cancelled' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/orders/{id}/refund',
    tags: ['Orders'],
    security: [{ bearerAuth: [] }],
    summary: 'Refund paid order (Admin only, Idempotent)',
    responses: { 200: { description: 'Order refunded' } },
  });

  // 5. Payments & Webhooks
  registry.registerPath({
    method: 'post',
    path: '/api/v1/payments/initialize',
    tags: ['Payments'],
    security: [{ bearerAuth: [] }],
    summary: 'Initialize Paystack or Flutterwave payment (Idempotent)',
    request: {
      headers: z.object({ 'Idempotency-Key': z.string() }),
    },
    responses: { 200: { description: 'Payment URL and reference returned' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/payments/verify/{reference}',
    tags: ['Payments'],
    security: [{ bearerAuth: [] }],
    summary: 'Verify payment transaction status with gateway',
    responses: { 200: { description: 'Payment status returned' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/webhooks/paystack',
    tags: ['Webhooks'],
    summary: 'Handle signed Paystack webhook events with deduplication',
    responses: { 200: { description: 'Webhook acknowledged' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/webhooks/flutterwave',
    tags: ['Webhooks'],
    summary: 'Handle signed Flutterwave webhook events with deduplication',
    responses: { 200: { description: 'Webhook acknowledged' } },
  });

  // 6. Inventory & Shipping
  registry.registerPath({
    method: 'get',
    path: '/api/v1/inventory/low-stock',
    tags: ['Inventory'],
    security: [{ bearerAuth: [] }],
    summary: 'List low-stock product variants',
    responses: { 200: { description: 'Low-stock variants' } },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/inventory/variants/{variantId}/stock',
    tags: ['Inventory'],
    security: [{ bearerAuth: [] }],
    summary: 'Atomically adjust variant stock quantity',
    responses: { 200: { description: 'Stock adjusted' } },
  });

  registry.registerPath({
    method: 'post',
    path: '/api/v1/shipping/quote',
    tags: ['Shipping'],
    summary: 'Calculate delivery fee and ETA',
    responses: { 200: { description: 'Delivery quote' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/shipping/orders/{orderId}/tracking',
    tags: ['Shipping'],
    security: [{ bearerAuth: [] }],
    summary: 'Track shipment status and timeline events',
    responses: { 200: { description: 'Tracking timeline' } },
  });

  // 7. Admin & Users
  registry.registerPath({
    method: 'get',
    path: '/api/v1/users/me',
    tags: ['Users'],
    security: [{ bearerAuth: [] }],
    summary: 'Get authenticated user profile',
    responses: { 200: { description: 'User profile' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/shipping/addresses',
    tags: ['Shipping'],
    security: [{ bearerAuth: [] }],
    summary: 'List saved shipping addresses',
    responses: { 200: { description: 'Saved addresses' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/users',
    tags: ['Admin'],
    security: [{ bearerAuth: [] }],
    summary: 'List platform users (Admin only)',
    responses: { 200: { description: 'Paginated users' } },
  });

  registry.registerPath({
    method: 'patch',
    path: '/api/v1/admin/products/{id}/status',
    tags: ['Admin'],
    security: [{ bearerAuth: [] }],
    summary: 'Moderate product active status (Admin only)',
    responses: { 200: { description: 'Product status updated' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/orders',
    tags: ['Admin'],
    security: [{ bearerAuth: [] }],
    summary: 'List all platform orders (Admin only)',
    responses: { 200: { description: 'Paginated orders' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/inventory/overview',
    tags: ['Admin'],
    security: [{ bearerAuth: [] }],
    summary: 'Get low-stock and out-of-stock SKU overview',
    responses: { 200: { description: 'Inventory overview' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/analytics/sales',
    tags: ['Admin'],
    security: [{ bearerAuth: [] }],
    summary: 'Sales analytics and top-selling SKUs',
    responses: { 200: { description: 'Sales analytics report' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/analytics/revenue',
    tags: ['Admin'],
    security: [{ bearerAuth: [] }],
    summary: 'Revenue breakdown by payment provider and refunds',
    responses: { 200: { description: 'Revenue report' } },
  });

  registry.registerPath({
    method: 'get',
    path: '/api/v1/admin/audit-logs',
    tags: ['Admin'],
    security: [{ bearerAuth: [] }],
    summary: 'Query immutable platform audit logs',
    responses: { 200: { description: 'Paginated audit logs' } },
  });

  const generator = new OpenApiGeneratorV31(registry.definitions);
  return generator.generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'CommerceX — Enterprise E-commerce API',
      version: '1.0.0',
      description:
        'Production-grade e-commerce backend with RBAC, Redis caching, BullMQ workers, idempotent checkout, pessimistic stock reservations, and Paystack/Flutterwave payments.',
    },
    servers: [{ url: 'http://localhost:4000', description: 'Local Development' }],
  });
}
