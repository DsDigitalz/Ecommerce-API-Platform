import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  APP_URL: z.string().url().default('http://localhost:4000'),
  CORS_ORIGIN: z.string().default('*'),
  DEFAULT_CURRENCY: z.string().length(3).default('NGN'),

  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgresql://commercex:commercex_secret@localhost:5432/commercex?schema=public'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  JWT_ACCESS_SECRET: z
    .string()
    .min(16)
    .default('commercex-test-access-secret-minimum-32-chars'),
  JWT_REFRESH_SECRET: z
    .string()
    .min(16)
    .default('commercex-test-refresh-secret-minimum-32-chars'),
  JWT_ACCESS_EXPIRES_IN: z.string().default('15m'),
  JWT_REFRESH_EXPIRES_IN: z.string().default('7d'),

  SMTP_HOST: z.string().default('localhost'),
  SMTP_PORT: z.coerce.number().int().positive().default(1025),
  SMTP_SECURE: z
    .string()
    .transform((v) => v === 'true')
    .default('false'),
  SMTP_USER: z.string().optional().default(''),
  SMTP_PASS: z.string().optional().default(''),
  EMAIL_FROM: z.string().default('noreply@commercex.dev'),

  PAYSTACK_SECRET_KEY: z.string().default('sk_test_demo'),
  PAYSTACK_BASE_URL: z.string().url().default('https://api.paystack.co'),
  FLUTTERWAVE_SECRET_KEY: z.string().default('FLWSECK_TEST-demo'),
  FLUTTERWAVE_WEBHOOK_HASH: z.string().default('flw_test_webhook_hash'),
  FLUTTERWAVE_BASE_URL: z.string().url().default('https://api.flutterwave.com/v3'),

  RESERVATION_TTL_MINUTES: z.coerce.number().int().positive().default(15),
  UPLOAD_DIR: z.string().default('uploads'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  throw new Error('Invalid environment variables');
}

export const env = parsed.data;
