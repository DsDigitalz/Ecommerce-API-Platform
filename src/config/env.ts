import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const DEFAULT_JWT_ACCESS = 'commercex-test-access-secret-minimum-32-chars';
const DEFAULT_JWT_REFRESH = 'commercex-test-refresh-secret-minimum-32-chars';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  APP_URL: z.string().url().default('http://localhost:4000'),
  CORS_ORIGIN: z.string().default('*'),
  DEFAULT_CURRENCY: z.string().length(3).default('NGN'),
  ALLOW_INSECURE_DEFAULTS: z
    .string()
    .transform((v) => v === 'true')
    .default('false'),

  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgresql://commercex:commercex_secret@localhost:5432/commercex?schema=public'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),

  JWT_ACCESS_SECRET: z.string().min(16).default(DEFAULT_JWT_ACCESS),
  JWT_REFRESH_SECRET: z.string().min(16).default(DEFAULT_JWT_REFRESH),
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

export type AppEnv = z.infer<typeof envSchema>;

export function assertProductionSecrets(config: AppEnv): void {
  if (config.NODE_ENV !== 'production' || config.ALLOW_INSECURE_DEFAULTS) {
    return;
  }

  const failures: string[] = [];
  if (
    config.JWT_ACCESS_SECRET === DEFAULT_JWT_ACCESS ||
    config.JWT_ACCESS_SECRET.includes('replace-with') ||
    config.JWT_ACCESS_SECRET.includes('local-dev')
  ) {
    failures.push('JWT_ACCESS_SECRET must be set to a strong non-default value in production');
  }
  if (
    config.JWT_REFRESH_SECRET === DEFAULT_JWT_REFRESH ||
    config.JWT_REFRESH_SECRET.includes('replace-with') ||
    config.JWT_REFRESH_SECRET.includes('local-dev')
  ) {
    failures.push('JWT_REFRESH_SECRET must be set to a strong non-default value in production');
  }
  if (config.PAYSTACK_SECRET_KEY === 'sk_test_demo' || config.PAYSTACK_SECRET_KEY.includes('replace_me')) {
    failures.push('PAYSTACK_SECRET_KEY must not use demo placeholder in production');
  }
  if (config.FLUTTERWAVE_SECRET_KEY.includes('demo') || config.FLUTTERWAVE_SECRET_KEY.includes('replace_me')) {
    failures.push('FLUTTERWAVE_SECRET_KEY must not use demo placeholder in production');
  }
  if (config.CORS_ORIGIN.trim() === '*') {
    failures.push('CORS_ORIGIN must specify explicit origin(s) instead of "*" in production');
  }

  if (failures.length > 0) {
    throw new Error(`Unsafe production environment configuration: ${failures.join('; ')}`);
  }
}

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  throw new Error('Invalid environment variables');
}

assertProductionSecrets(parsed.data);

export const env = parsed.data;
