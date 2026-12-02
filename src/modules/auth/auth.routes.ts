import { Router, Request, Response } from 'express';
import { asyncHandler } from '../../common/utils/asyncHandler';
import { validate } from '../../common/middleware/validate';
import { authenticate } from '../../common/middleware/auth';
import { rateLimit } from '../../common/middleware/rateLimit';
import { auditFromRequest } from '../../common/utils/audit';
import {
  forgotPasswordSchema,
  loginSchema,
  refreshSchema,
  registerSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from './auth.schema';
import {
  loginUser,
  logoutUser,
  registerUser,
  requestPasswordReset,
  resetUserPassword,
  rotateRefreshToken,
  verifyUserEmail,
} from './auth.service';

export const authRouter = Router();

const authLimiter = rateLimit({
  keyPrefix: 'auth',
  windowSeconds: 900,
  maxRequests: 25,
  keyGenerator: (req) => `${req.ip}:${req.body?.email ?? 'anon'}`,
});

authRouter.post(
  '/register',
  authLimiter,
  validate({ body: registerSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await registerUser(req.body);
    await auditFromRequest(req, 'USER_REGISTERED', 'User', result.user.id, {
      role: result.user.role,
    });
    res.status(201).json({ success: true, data: result });
  })
);

authRouter.post(
  '/login',
  authLimiter,
  validate({ body: loginSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await loginUser(req.body);
    await auditFromRequest(req, 'USER_LOGGED_IN', 'User', result.user.id);
    res.status(200).json({ success: true, data: result });
  })
);

authRouter.post(
  '/refresh',
  validate({ body: refreshSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const tokens = await rotateRefreshToken(req.body.refreshToken);
    res.status(200).json({ success: true, data: tokens });
  })
);

authRouter.post(
  '/logout',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    await logoutUser(req.user!.id, req.user!.jti, req.body?.refreshToken);
    await auditFromRequest(req, 'USER_LOGGED_OUT', 'User', req.user!.id);
    res.status(200).json({ success: true, message: 'Logged out successfully' });
  })
);

authRouter.post(
  '/verify-email',
  validate({ body: verifyEmailSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    await verifyUserEmail(req.body.token);
    res.status(200).json({ success: true, message: 'Email verified successfully' });
  })
);

authRouter.post(
  '/forgot-password',
  authLimiter,
  validate({ body: forgotPasswordSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await requestPasswordReset(req.body.email);
    res.status(200).json({
      success: true,
      message: 'If that email exists, password reset instructions have been sent',
      data: result,
    });
  })
);

authRouter.post(
  '/reset-password',
  authLimiter,
  validate({ body: resetPasswordSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    await resetUserPassword(req.body.token, req.body.newPassword);
    res.status(200).json({ success: true, message: 'Password reset successfully' });
  })
);
