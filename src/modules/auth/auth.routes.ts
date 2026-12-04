import { Router, Request, Response } from 'express';
import { asyncHandler } from '../../common/utils/asyncHandler';
import { validate } from '../../common/middleware/validate';
import { authenticate } from '../../common/middleware/auth';
import { rateLimit } from '../../common/middleware/rateLimit';
import { auditFromRequest } from '../../common/utils/audit';
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  refreshSchema,
  registerSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from './auth.schema';
import {
  changeUserPassword,
  getAuthenticatedProfile,
  listActiveSessions,
  loginUser,
  logoutUser,
  registerUser,
  requestPasswordReset,
  resendEmailVerification,
  resetUserPassword,
  revokeUserSession,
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

authRouter.get(
  '/me',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const profile = await getAuthenticatedProfile(req.user!.id, req.user!.jti);
    res.json({ success: true, data: profile });
  })
);

authRouter.get(
  '/sessions',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const sessions = await listActiveSessions(req.user!.id);
    res.json({ success: true, data: sessions });
  })
);

authRouter.delete(
  '/sessions/:sessionId',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const sessionId = String(req.params.sessionId);
    await revokeUserSession(req.user!.id, sessionId);
    await auditFromRequest(req, 'SESSION_REVOKED', 'RefreshToken', sessionId);
    res.status(204).send();
  })
);

authRouter.post(
  '/change-password',
  authenticate,
  validate({ body: changePasswordSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    await changeUserPassword(req.user!.id, req.body.currentPassword, req.body.newPassword);
    await auditFromRequest(req, 'PASSWORD_CHANGED', 'User', req.user!.id);
    res.status(200).json({ success: true, message: 'Password updated successfully' });
  })
);

authRouter.post(
  '/resend-verification',
  authLimiter,
  validate({ body: resendVerificationSchema }),
  asyncHandler(async (req: Request, res: Response) => {
    const result = await resendEmailVerification(req.body.email);
    res.status(200).json({
      success: true,
      message: 'If the account exists and is unverified, a verification email has been sent',
      data: result,
    });
  })
);
