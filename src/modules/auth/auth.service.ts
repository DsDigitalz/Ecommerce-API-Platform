import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { TokenType, UserRole } from '@prisma/client';
import { v4 as uuidv4 } from 'uuid';
import { prisma } from '../../config/prisma';
import { env } from '../../config/env';
import { getRedisClient } from '../../config/redis';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnauthorizedError,
} from '../../common/errors/AppError';
import { generateRandomToken, sha256 } from '../../common/utils/crypto';
import { enqueueEmail } from '../../jobs/queues';

function parseDurationMs(expr: string, fallbackMs: number): number {
  const match = /^(\d+)([smhd])$/.exec(expr.trim());
  if (!match) return fallbackMs;
  const value = Number(match[1]);
  const unit = match[2];
  const multipliers: Record<string, number> = {
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
  };
  return value * multipliers[unit];
}

function signAccessToken(user: { id: string; email: string; role: UserRole }): {
  token: string;
  jti: string;
} {
  const jti = uuidv4();
  const token = jwt.sign(
    { sub: user.id, email: user.email, role: user.role, jti },
    env.JWT_ACCESS_SECRET,
    { expiresIn: env.JWT_ACCESS_EXPIRES_IN as jwt.SignOptions['expiresIn'] }
  );
  return { token, jti };
}

async function issueTokenPair(
  user: { id: string; email: string; role: UserRole },
  familyId?: string
): Promise<{ accessToken: string; refreshToken: string }> {
  const { token: accessToken } = signAccessToken(user);
  const rawRefresh = generateRandomToken(48);
  const tokenHash = sha256(rawRefresh);
  const expiresAt = new Date(Date.now() + parseDurationMs(env.JWT_REFRESH_EXPIRES_IN, 7 * 86_400_000));

  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash,
      familyId: familyId ?? uuidv4(),
      expiresAt,
    },
  });

  return { accessToken, refreshToken: rawRefresh };
}

export async function registerUser(input: {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  phone?: string;
  role: UserRole;
}) {
  const existing = await prisma.user.findUnique({ where: { email: input.email } });
  if (existing) {
    throw new ConflictError('An account with this email already exists');
  }

  const passwordHash = await bcrypt.hash(input.password, 10);
  const user = await prisma.user.create({
    data: {
      email: input.email,
      passwordHash,
      firstName: input.firstName,
      lastName: input.lastName,
      phone: input.phone,
      role: input.role,
    },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      role: true,
      isEmailVerified: true,
      createdAt: true,
    },
  });

  const verificationRaw = generateRandomToken(32);
  await prisma.verificationToken.create({
    data: {
      userId: user.id,
      type: TokenType.EMAIL_VERIFICATION,
      tokenHash: sha256(verificationRaw),
      expiresAt: new Date(Date.now() + 24 * 3_600_000),
    },
  });

  await enqueueEmail('email-verification', {
    to: user.email,
    subject: 'Verify your CommerceX account',
    html: `<p>Welcome to CommerceX, ${user.firstName}! Use verification token: <code>${verificationRaw}</code></p>`,
  });

  const tokens = await issueTokenPair(user);

  return {
    user,
    ...tokens,
    verificationTokenPreview: env.NODE_ENV === 'test' ? verificationRaw : undefined,
  };
}

export async function loginUser(input: { email: string; password: string }) {
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  if (!user) {
    throw new UnauthorizedError('Invalid email or password');
  }

  if (!user.isActive) {
    throw new ForbiddenError('Account has been suspended');
  }

  const valid = await bcrypt.compare(input.password, user.passwordHash);
  if (!valid) {
    throw new UnauthorizedError('Invalid email or password');
  }

  const tokens = await issueTokenPair(user);

  return {
    user: {
      id: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      role: user.role,
      isEmailVerified: user.isEmailVerified,
    },
    ...tokens,
  };
}

export async function rotateRefreshToken(rawRefreshToken: string) {
  const tokenHash = sha256(rawRefreshToken);
  const stored = await prisma.refreshToken.findUnique({
    where: { tokenHash },
    include: { user: true },
  });

  if (!stored) {
    throw new UnauthorizedError('Invalid refresh token');
  }

  // Reuse detection: if a previously rotated token is replayed, revoke the entire family.
  if (stored.revokedAt) {
    await prisma.refreshToken.updateMany({
      where: { familyId: stored.familyId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    throw new UnauthorizedError('Refresh token reuse detected; session revoked');
  }

  if (stored.expiresAt < new Date() || !stored.user.isActive) {
    throw new UnauthorizedError('Refresh token expired or account inactive');
  }

  await prisma.refreshToken.update({
    where: { id: stored.id },
    data: { revokedAt: new Date() },
  });

  return issueTokenPair(stored.user, stored.familyId);
}

export async function logoutUser(userId: string, accessJti: string, refreshToken?: string) {
  try {
    const redis = getRedisClient();
    const ttlSec = Math.ceil(parseDurationMs(env.JWT_ACCESS_EXPIRES_IN, 900_000) / 1000);
    await redis.set(`auth:revoked:${accessJti}`, '1', 'EX', ttlSec);
  } catch {
    // Graceful degradation
  }

  if (refreshToken) {
    await prisma.refreshToken.updateMany({
      where: { userId, tokenHash: sha256(refreshToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  } else {
    await prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }
}

export async function verifyUserEmail(rawToken: string) {
  const token = await prisma.verificationToken.findUnique({
    where: { tokenHash: sha256(rawToken) },
  });

  if (
    !token ||
    token.type !== TokenType.EMAIL_VERIFICATION ||
    token.usedAt ||
    token.expiresAt < new Date()
  ) {
    throw new BadRequestError('Invalid or expired verification token');
  }

  await prisma.$transaction([
    prisma.verificationToken.update({
      where: { id: token.id },
      data: { usedAt: new Date() },
    }),
    prisma.user.update({
      where: { id: token.userId },
      data: { isEmailVerified: true },
    }),
  ]);
}

export async function requestPasswordReset(email: string) {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return { resetTokenPreview: undefined };

  const rawToken = generateRandomToken(32);
  await prisma.verificationToken.create({
    data: {
      userId: user.id,
      type: TokenType.PASSWORD_RESET,
      tokenHash: sha256(rawToken),
      expiresAt: new Date(Date.now() + 60 * 60_000),
    },
  });

  await enqueueEmail('password-reset', {
    to: user.email,
    subject: 'CommerceX Password Reset',
    html: `<p>Use this password reset token (valid for 1 hour): <code>${rawToken}</code></p>`,
  });

  return { resetTokenPreview: env.NODE_ENV === 'test' ? rawToken : undefined };
}

export async function resetUserPassword(rawToken: string, newPassword: string) {
  const token = await prisma.verificationToken.findUnique({
    where: { tokenHash: sha256(rawToken) },
  });

  if (
    !token ||
    token.type !== TokenType.PASSWORD_RESET ||
    token.usedAt ||
    token.expiresAt < new Date()
  ) {
    throw new BadRequestError('Invalid or expired password reset token');
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);

  await prisma.$transaction([
    prisma.verificationToken.update({
      where: { id: token.id },
      data: { usedAt: new Date() },
    }),
    prisma.user.update({
      where: { id: token.userId },
      data: { passwordHash },
    }),
    prisma.refreshToken.updateMany({
      where: { userId: token.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
  ]);
}

export async function getAuthenticatedProfile(userId: string, jti: string) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      firstName: true,
      lastName: true,
      phone: true,
      role: true,
      isEmailVerified: true,
      isActive: true,
      createdAt: true,
    },
  });
  if (!user) {
    throw new NotFoundError('User not found');
  }
  return {
    user,
    claims: {
      sub: user.id,
      email: user.email,
      role: user.role,
      jti,
    },
  };
}

export async function listActiveSessions(userId: string) {
  return prisma.refreshToken.findMany({
    where: {
      userId,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      familyId: true,
      createdAt: true,
      expiresAt: true,
    },
  });
}

export async function revokeUserSession(userId: string, sessionId: string) {
  const session = await prisma.refreshToken.findFirst({
    where: { id: sessionId, userId },
  });
  if (!session) {
    throw new NotFoundError('Session not found');
  }
  if (!session.revokedAt) {
    await prisma.refreshToken.update({
      where: { id: session.id },
      data: { revokedAt: new Date() },
    });
  }
}

export async function changeUserPassword(
  userId: string,
  currentPassword: string,
  newPassword: string
) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    throw new NotFoundError('User not found');
  }

  const valid = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!valid) {
    throw new UnauthorizedError('Current password is incorrect');
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
    prisma.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
  ]);
}

export async function resendEmailVerification(email: string) {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || user.isEmailVerified) {
    return { verificationTokenPreview: undefined };
  }

  const verificationRaw = generateRandomToken(32);
  await prisma.verificationToken.create({
    data: {
      userId: user.id,
      type: TokenType.EMAIL_VERIFICATION,
      tokenHash: sha256(verificationRaw),
      expiresAt: new Date(Date.now() + 24 * 3_600_000),
    },
  });

  await enqueueEmail('email-verification', {
    to: user.email,
    subject: 'Verify your CommerceX account',
    html: `<p>Welcome to CommerceX, ${user.firstName}! Use verification token: <code>${verificationRaw}</code></p>`,
  });

  return { verificationTokenPreview: env.NODE_ENV === 'test' ? verificationRaw : undefined };
}
