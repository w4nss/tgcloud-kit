import 'dotenv/config';
import { z } from 'zod';

const booleanEnvSchema = z
  .enum(['true', 'false', '1', '0'])
  .default('true')
  .transform((v) => v === 'true' || v === '1');

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    HOST: z.string().min(1).default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    APP_ORIGIN: z
      .string()
      .url()
      .default('http://localhost:3000')
      .transform((url) => url.replace(/\/+$/, '')),
    DATABASE_URL: z
      .string()
      .min(1, 'DATABASE_URL is required')
      .refine(
        (val) => val.startsWith('postgres://') || val.startsWith('postgresql://'),
        'DATABASE_URL must start with postgres:// or postgresql://',
      ),
    ENCRYPTION_MASTER_KEY: z
      .string()
      .regex(
        /^[0-9a-fA-F]{64}$/,
        'ENCRYPTION_MASTER_KEY must be exactly 64 hex characters (32 bytes)',
      ),
    AUTH_MODE: z.enum(['single', 'multi']).default('single'),
    ADMIN_SECRET: z.string().optional(),
    ALLOW_REGISTRATION: booleanEnvSchema,
    FREE_MONTHLY_LIMIT: z.coerce.number().int().min(0).default(5000),
    TELEGRAM_API_BASE_URL: z
      .string()
      .url()
      .default('https://api.telegram.org')
      .transform((url) => url.replace(/\/+$/, '')),
    RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  })
  .superRefine((data, ctx) => {
    if (data.AUTH_MODE === 'single') {
      if (!data.ADMIN_SECRET || data.ADMIN_SECRET.length < 16) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['ADMIN_SECRET'],
          message: 'ADMIN_SECRET is required and must be at least 16 characters when AUTH_MODE=single',
        });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(rawEnv: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `  - ${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${formatted}`);
  }
  return result.data;
}

export function loadEnv(): Env {
  return parseEnv(process.env);
}
