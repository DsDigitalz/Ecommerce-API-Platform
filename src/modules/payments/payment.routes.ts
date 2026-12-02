import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { PaymentProvider } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { authenticate } from '../../common/middleware/auth';
import { validate } from '../../common/middleware/validate';
import { requireIdempotencyKey } from '../../common/middleware/idempotency';
import { asyncHandler } from '../../common/utils/asyncHandler';
import { auditFromRequest } from '../../common/utils/audit';
import {
  ingestWebhookEvent,
  initializeOrderPayment,
  verifyPaymentTransaction,
} from './payment.service';

export const paymentsRouter = Router();
export const webhooksRouter = Router();

const initPaymentSchema = z.object({
  orderId: z.string().uuid(),
  provider: z.nativeEnum(PaymentProvider).default(PaymentProvider.PAYSTACK),
  callbackUrl: z.string().url().optional(),
});

paymentsRouter.post(
  '/initialize',
  authenticate,
  requireIdempotencyKey(),
  validate({ body: initPaymentSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await initializeOrderPayment({
      orderId: req.body.orderId,
      userId: req.user!.id,
      userEmail: req.user!.email,
      provider: req.body.provider,
      callbackUrl: req.body.callbackUrl,
    });

    await auditFromRequest(req, 'PAYMENT_INITIALIZED', 'Payment', result.payment.id, {
      provider: result.payment.provider,
      reference: result.payment.reference,
    });

    res.status(200).json({ success: true, data: result });
  })
);

paymentsRouter.get(
  '/verify/:reference',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const payment = await verifyPaymentTransaction(String(req.params.reference), req.user!.id);
    res.json({ success: true, data: payment });
  })
);

paymentsRouter.get(
  '/order/:orderId',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const payments = await prisma.payment.findMany({
      where: {
        orderId: String(req.params.orderId),
        order: { userId: req.user!.id },
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ success: true, data: payments });
  })
);

webhooksRouter.post(
  '/paystack',
  asyncHandler(async (req: Request, res: Response) => {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
    const result = await ingestWebhookEvent({
      provider: PaymentProvider.PAYSTACK,
      rawBody,
      headers: req.headers,
      payload: req.body,
    });
    res.status(200).json({ received: true, deduplicated: result.deduplicated });
  })
);

webhooksRouter.post(
  '/flutterwave',
  asyncHandler(async (req: Request, res: Response) => {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
    const result = await ingestWebhookEvent({
      provider: PaymentProvider.FLUTTERWAVE,
      rawBody,
      headers: req.headers,
      payload: req.body,
    });
    res.status(200).json({ received: true, deduplicated: result.deduplicated });
  })
);
