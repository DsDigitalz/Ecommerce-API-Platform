import { Request } from 'express';
import { prisma } from '../../config/prisma';
import { logger } from '../utils/logger';

export interface AuditInput {
  actorId?: string;
  actorRole?: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata?: Record<string, unknown>;
  ipAddress?: string;
  requestId?: string;
}

export async function recordAuditLog(input: AuditInput): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        actorId: input.actorId,
        actorRole: input.actorRole,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        metadata: (input.metadata ?? {}) as object,
        ipAddress: input.ipAddress,
        requestId: input.requestId,
      },
    });
  } catch (error) {
    logger.warn({ error, action: input.action }, 'Failed to write audit log');
  }
}

export function auditFromRequest(
  req: Request,
  action: string,
  entityType: string,
  entityId: string,
  metadata?: Record<string, unknown>
): Promise<void> {
  return recordAuditLog({
    actorId: req.user?.id,
    actorRole: req.user?.role,
    action,
    entityType,
    entityId,
    metadata,
    ipAddress: req.ip,
    requestId: req.requestId,
  });
}
