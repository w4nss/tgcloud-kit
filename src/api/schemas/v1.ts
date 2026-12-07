import { z } from 'zod';
import { SCHEDULED_JOB_STATUSES } from '../../db/schema.js';
import {
  broadcastMethodSchema,
  chatIdSchema,
  telegramMethodSchema,
} from './telegram.js';

export const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_.:-]+$/, 'idempotencyKey may only contain letters, digits, _, ., :, -');

export const cronNameSchema = z
  .string()
  .regex(/^[a-zA-Z0-9_-]{2,64}$/, 'Cron name must match ^[a-zA-Z0-9_-]{2,64}$');

export const createJobBodySchema = z.object({
  chatId: chatIdSchema,
  method: telegramMethodSchema,
  payload: z.record(z.unknown()),
  runAt: z.string().datetime({ offset: true }).optional(),
  delaySeconds: z.number().int().min(0).max(31_536_000).optional(),
  idempotencyKey: idempotencyKeySchema.optional(),
});

export const listJobsQuerySchema = z.object({
  status: z.enum(SCHEDULED_JOB_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().uuid().optional(),
});

export const jobIdParamsSchema = z.object({
  id: z.string().uuid(),
});

export const cronNameParamsSchema = z.object({
  name: cronNameSchema,
});

export const upsertCronBodySchema = z.object({
  cron: z.string().min(5).max(128),
  timezone: z.string().min(1).max(64).default('UTC'),
  chatId: chatIdSchema,
  method: telegramMethodSchema,
  payload: z.record(z.unknown()),
  enabled: z.boolean().default(true),
});

export const patchCronBodySchema = z.object({
  enabled: z.boolean(),
});

export const createBroadcastBodySchema = z.object({
  name: z.string().min(1).max(128).optional(),
  chatIds: z.array(chatIdSchema).min(1).max(50_000),
  method: broadcastMethodSchema,
  payload: z.record(z.unknown()),
  skipBlocked: z.boolean().default(true),
  idempotencyKey: idempotencyKeySchema.optional(),
});

export const listBroadcastsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().uuid().optional(),
});

export const broadcastIdParamsSchema = z.object({
  id: z.string().uuid(),
});

export const listBlockedChatsQuerySchema = z.object({
  since: z.string().datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(500),
  cursor: z.string().min(1).max(128).optional(),
});

export const blockedChatParamsSchema = z.object({
  chatId: chatIdSchema,
});
