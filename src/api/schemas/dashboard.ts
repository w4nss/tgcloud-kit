import { z } from 'zod';
import { SCHEDULED_JOB_STATUSES } from '../../db/schema.js';
import { cronNameSchema } from './v1.js';

export const registerBodySchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(8).max(128),
});

export const loginBodySchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255).optional(),
  password: z.string().min(1).max(128).optional(),
  secret: z.string().min(1).max(256).optional(),
});

export const botTokenSchema = z
  .string()
  .trim()
  .regex(/^\d{6,15}:[A-Za-z0-9_-]{20,}$/, 'Invalid Telegram BOT_TOKEN format');

export const createProjectBodySchema = z.object({
  name: z.string().trim().min(1).max(100),
  botToken: botTokenSchema,
  rateLimitPerSec: z.number().int().min(1).max(28).default(25),
});

export const updateProjectBodySchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    botToken: botTokenSchema.optional(),
    rateLimitPerSec: z.number().int().min(1).max(28).optional(),
    status: z.enum(['active', 'paused']).optional(),
  })
  .refine(
    (data) =>
      data.name !== undefined ||
      data.botToken !== undefined ||
      data.rateLimitPerSec !== undefined ||
      data.status !== undefined,
    'At least one field must be provided',
  );

export const createApiKeyBodySchema = z.object({
  name: z.string().trim().min(1).max(80).default('Default key'),
});

export const projectIdParamsSchema = z.object({
  id: z.string().uuid(),
});

export const projectKeyParamsSchema = z.object({
  id: z.string().uuid(),
  keyId: z.string().uuid(),
});

export const projectJobParamsSchema = z.object({
  id: z.string().uuid(),
  jobId: z.string().uuid(),
});

export const projectCronParamsSchema = z.object({
  id: z.string().uuid(),
  name: cronNameSchema,
});

export const projectBroadcastParamsSchema = z.object({
  id: z.string().uuid(),
  bId: z.string().uuid(),
});

export const dashboardJobsQuerySchema = z.object({
  status: z.enum(SCHEDULED_JOB_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
