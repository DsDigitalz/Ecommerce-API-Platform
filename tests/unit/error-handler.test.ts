import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { errorHandler } from '../../src/common/middleware/errorHandler';
import { BadRequestError } from '../../src/common/errors/AppError';

function createMockRes() {
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
  return res as unknown as Response;
}

describe('Global Error Handler Middleware', () => {
  const req = { requestId: 'req-123', originalUrl: '/api/v1/test' } as Request;
  const next = jest.fn();

  it('formats AppError cleanly', () => {
    const res = createMockRes();
    errorHandler(new BadRequestError('Invalid payload'), req, res, next);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: expect.objectContaining({ code: 'BAD_REQUEST', requestId: 'req-123' }),
      })
    );
  });

  it('formats ZodError as 422 VALIDATION_ERROR', () => {
    const res = createMockRes();
    const parsed = z.object({ email: z.string().email() }).safeParse({ email: 'not-an-email' });
    if (!parsed.success) {
      errorHandler(parsed.error, req, res, next);
    }
    expect(res.status).toHaveBeenCalledWith(422);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({ code: 'VALIDATION_ERROR' }),
      })
    );
  });

  it('maps Prisma P2002 and P2025 errors to 409 and 404', () => {
    const res1 = createMockRes();
    const p2002 = new Prisma.PrismaClientKnownRequestError('Unique constraint', {
      code: 'P2002',
      clientVersion: '6.19.3',
    });
    errorHandler(p2002, req, res1, next);
    expect(res1.status).toHaveBeenCalledWith(409);

    const res2 = createMockRes();
    const p2025 = new Prisma.PrismaClientKnownRequestError('Record not found', {
      code: 'P2025',
      clientVersion: '6.19.3',
    });
    errorHandler(p2025, req, res2, next);
    expect(res2.status).toHaveBeenCalledWith(404);
  });

  it('returns 500 INTERNAL_SERVER_ERROR for unknown exceptions', () => {
    const res = createMockRes();
    errorHandler(new Error('Boom'), req, res, next);
    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        error: expect.objectContaining({ code: 'INTERNAL_SERVER_ERROR' }),
      })
    );
  });
});
