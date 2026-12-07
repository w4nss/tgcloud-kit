import { and, asc, desc, eq, gte, gt, inArray, lt, ne, or } from 'drizzle-orm';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { AppDatabase } from '../../db/index.js';
import {
  blockedChats,
  broadcastRecipients,
  broadcasts,
  cronRules,
  scheduledJobs,
} from '../../db/schema.js';
import { SCHEDULED_JOB_EXPIRE_SEC } from '../../queue/job-executor.js';
import {
  QUEUE_BROADCAST_RUN,
  QUEUE_SCHEDULED_JOB,
  type QueueScheduler,
} from '../../queue/queues.js';
import type { QuotaService } from '../../queue/quota.js';
import { validateCronAndTimezone } from '../../queue/retry-policy.js';
import { createApiKeyAuthHook } from '../auth.js';
import { AppError, notFound, projectNotActive, quotaExceeded, validationError } from '../errors.js';
import { validateTelegramPayload } from '../schemas/telegram.js';
import {
  blockedChatParamsSchema,
  broadcastIdParamsSchema,
  createBroadcastBodySchema,
  createJobBodySchema,
  cronNameParamsSchema,
  jobIdParamsSchema,
  listBlockedChatsQuerySchema,
  listBroadcastsQuerySchema,
  listJobsQuerySchema,
  patchCronBodySchema,
  upsertCronBodySchema,
} from '../schemas/v1.js';
import {
  cancelBroadcastForProject,
  cancelJobForProject,
  deleteCronForProject,
  patchCronStatusForProject,
  upsertCronForProject,
} from '../services/operations.js';

export interface V1RoutesDeps {
  db: AppDatabase;
  queue: QueueScheduler;
  quota: QuotaService;
  rateLimits?: {
    ipPerMin?: number;
    jobsPerMin?: number;
    broadcastsPerMin?: number;
    readsPerMin?: number;
  };
}

const RECIPIENT_INSERT_CHUNK_SIZE = 1_000;
const BLOCKED_LOOKUP_CHUNK_SIZE = 2_000;

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const code = (err as { code?: unknown }).code;
    if (code === '23505') return true;
    const cause = (err as { cause?: { code?: unknown } }).cause;
    if (cause?.code === '23505') return true;
  }
  return false;
}

function serializeJob(row: typeof scheduledJobs.$inferSelect) {
  return {
    id: row.id,
    source: row.source,
    cronRuleId: row.cronRuleId,
    idempotencyKey: row.idempotencyKey,
    method: row.method,
    chatId: row.chatId,
    payload: row.payload,
    runAt: row.runAt.toISOString(),
    status: row.status,
    attempts: row.attempts,
    lastErrorCode: row.lastErrorCode,
    lastErrorMessage: row.lastErrorMessage,
    telegramMessageId: row.telegramMessageId !== null ? row.telegramMessageId.toString() : null,
    executedAt: row.executedAt ? row.executedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function serializeBroadcast(row: typeof broadcasts.$inferSelect) {
  return {
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    name: row.name,
    method: row.method,
    status: row.status,
    totalCount: row.totalCount,
    skippedBlockedCount: row.skippedBlockedCount,
    sentCount: row.sentCount,
    blockedCount: row.blockedCount,
    failedCount: row.failedCount,
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function serializeCron(row: typeof cronRules.$inferSelect, nextRunAt: string | null) {
  return {
    id: row.id,
    name: row.name,
    cron: row.cronExpression,
    timezone: row.timezone,
    chatId: row.chatId,
    method: row.method,
    payload: row.payload,
    enabled: row.status === 'active',
    status: row.status,
    nextRunAt,
    lastTriggeredAt: row.lastTriggeredAt ? row.lastTriggeredAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function rateLimitKeyByApiKey(req: FastifyRequest): string {
  return req.apiKeyContext ? `apikey:${req.apiKeyContext.apiKeyId}` : `ip:${req.ip}`;
}

export async function registerV1Routes(app: FastifyInstance, deps: V1RoutesDeps): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const authenticateApiKey = createApiKeyAuthHook(deps.db);
  const failedAuthIpLimit = deps.rateLimits?.ipPerMin ?? 60;
  const jobsLimit = deps.rateLimits?.jobsPerMin ?? 60;
  const broadcastsLimit = deps.rateLimits?.broadcastsPerMin ?? 5;
  const readsLimit = deps.rateLimits?.readsPerMin ?? 120;

  // Per-IP anti-bruteforce limiter counts ONLY failed Bearer auth attempts so valid multi-tenant
  // bots sharing tgcloud.ai egress NAT IPs are never throttled by IP (bounded strictly per apiKey).
  const failedAuthIpLimiter = app.createRateLimit({
    max: failedAuthIpLimit,
    timeWindow: '1 minute',
    keyGenerator: (req) => `authfail:${req.ip}`,
  });

  app.addHook('onRequest', async (request, reply) => {
    const peek = await failedAuthIpLimiter(request, { increment: false });
    if (!peek.isAllowed && peek.isExceeded) {
      reply.header('retry-after', peek.ttlInSeconds);
      throw new AppError(
        429,
        'RATE_LIMITED',
        `Rate limit exceeded. Retry in ${peek.ttlInSeconds}s.`,
        { retryAfterSec: peek.ttlInSeconds },
      );
    }

    try {
      await authenticateApiKey(request);
    } catch (err) {
      await failedAuthIpLimiter(request, { increment: true });
      throw err;
    }
  });

  // ---- JOBS ----

  typed.post(
    '/jobs',
    {
      schema: {
        tags: ['v1 Jobs'],
        summary: 'Schedule a delayed Telegram Bot API job',
        body: createJobBodySchema,
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: jobsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.apiKeyContext!;
      if (ctx.projectStatus !== 'active') {
        throw projectNotActive(ctx.projectStatus);
      }

      const body = request.body;
      const hasRunAt = body.runAt !== undefined;
      const hasDelay = body.delaySeconds !== undefined;
      if (hasRunAt === hasDelay) {
        throw validationError('Provide exactly one of runAt or delaySeconds');
      }

      const cleanPayload = validateTelegramPayload(body.method, body.payload);
      const now = new Date();
      let runAt: Date;
      if (hasRunAt) {
        runAt = new Date(body.runAt!);
        if (Number.isNaN(runAt.getTime())) {
          throw validationError('Invalid runAt timestamp');
        }
        if (runAt.getTime() < now.getTime() - 5_000) {
          throw validationError("Field 'runAt' must be in the future");
        }
      } else {
        runAt = new Date(now.getTime() + body.delaySeconds! * 1_000);
      }

      // Check idempotency before reserving quota
      if (body.idempotencyKey) {
        const [existing] = await deps.db
          .select()
          .from(scheduledJobs)
          .where(
            and(
              eq(scheduledJobs.projectId, ctx.projectId),
              eq(scheduledJobs.idempotencyKey, body.idempotencyKey),
            ),
          )
          .limit(1);

        if (existing) {
          return reply.code(200).send({
            id: existing.id,
            status: existing.status,
            runAt: existing.runAt.toISOString(),
            idempotencyKey: existing.idempotencyKey,
            deduplicated: true,
          });
        }
      }

      const reservation = await deps.quota.reserve(ctx.userId, 1, now);
      if (!reservation.allowed) {
        throw quotaExceeded(reservation.usedCount, reservation.monthlyLimit);
      }

      const initialStatus = runAt.getTime() <= now.getTime() ? 'queued' : 'scheduled';
      let insertedRow: typeof scheduledJobs.$inferSelect;
      try {
        const [row] = await deps.db
          .insert(scheduledJobs)
          .values({
            projectId: ctx.projectId,
            source: 'timer',
            idempotencyKey: body.idempotencyKey ?? null,
            method: body.method,
            chatId: body.chatId,
            payload: cleanPayload,
            runAt,
            status: initialStatus,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        insertedRow = row!;
      } catch (err) {
        await deps.quota.refund(ctx.userId, 1, now);
        if (body.idempotencyKey && isPgUniqueViolation(err)) {
          const [winner] = await deps.db
            .select()
            .from(scheduledJobs)
            .where(
              and(
                eq(scheduledJobs.projectId, ctx.projectId),
                eq(scheduledJobs.idempotencyKey, body.idempotencyKey),
              ),
            )
            .limit(1);
          if (winner) {
            return reply.code(200).send({
              id: winner.id,
              status: winner.status,
              runAt: winner.runAt.toISOString(),
              idempotencyKey: winner.idempotencyKey,
              deduplicated: true,
            });
          }
        }
        throw err;
      }

      let bossJobId: string | null;
      try {
        bossJobId = await deps.queue.send(
          QUEUE_SCHEDULED_JOB,
          { scheduledJobId: insertedRow.id },
          {
            startAfter: runAt.getTime() > now.getTime() ? runAt : undefined,
            singletonKey: insertedRow.id,
            expireInSeconds: SCHEDULED_JOB_EXPIRE_SEC,
          },
        );
      } catch (err) {
        await deps.db
          .update(scheduledJobs)
          .set({
            status: 'failed_permanent',
            lastErrorMessage: 'Failed to enqueue job in queue backend',
            updatedAt: new Date(),
          })
          .where(eq(scheduledJobs.id, insertedRow.id));
        await deps.quota.refund(ctx.userId, 1, now);
        throw err;
      }

      if (bossJobId) {
        await deps.db
          .update(scheduledJobs)
          .set({ pgbossJobId: bossJobId })
          .where(eq(scheduledJobs.id, insertedRow.id));
      }

      return reply.code(201).send({
        id: insertedRow.id,
        status: insertedRow.status,
        runAt: insertedRow.runAt.toISOString(),
        idempotencyKey: insertedRow.idempotencyKey,
        deduplicated: false,
      });
    },
  );

  typed.get(
    '/jobs',
    {
      schema: {
        tags: ['v1 Jobs'],
        summary: 'List scheduled jobs for the project',
        querystring: listJobsQuerySchema,
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: readsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request) => {
      const ctx = request.apiKeyContext!;
      const { status, limit, cursor } = request.query;

      const conditions = [eq(scheduledJobs.projectId, ctx.projectId)];
      if (status) {
        conditions.push(eq(scheduledJobs.status, status));
      }
      if (cursor) {
        const [cursorRow] = await deps.db
          .select({ id: scheduledJobs.id, createdAt: scheduledJobs.createdAt })
          .from(scheduledJobs)
          .where(and(eq(scheduledJobs.id, cursor), eq(scheduledJobs.projectId, ctx.projectId)))
          .limit(1);
        if (!cursorRow) {
          return { items: [], nextCursor: null };
        }
        const cursorCond = or(
          lt(scheduledJobs.createdAt, cursorRow.createdAt),
          and(eq(scheduledJobs.createdAt, cursorRow.createdAt), lt(scheduledJobs.id, cursorRow.id)),
        );
        if (cursorCond) {
          conditions.push(cursorCond);
        }
      }

      const rows = await deps.db
        .select()
        .from(scheduledJobs)
        .where(and(...conditions))
        .orderBy(desc(scheduledJobs.createdAt), desc(scheduledJobs.id))
        .limit(limit + 1);

      const hasMore = rows.length > limit;
      const items = (hasMore ? rows.slice(0, limit) : rows).map(serializeJob);
      return {
        items,
        nextCursor: hasMore ? items[items.length - 1]!.id : null,
      };
    },
  );

  typed.get(
    '/jobs/:id',
    {
      schema: {
        tags: ['v1 Jobs'],
        summary: 'Get status of a single scheduled job',
        params: jobIdParamsSchema,
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: readsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request) => {
      const ctx = request.apiKeyContext!;
      const [row] = await deps.db
        .select()
        .from(scheduledJobs)
        .where(and(eq(scheduledJobs.id, request.params.id), eq(scheduledJobs.projectId, ctx.projectId)))
        .limit(1);

      if (!row) {
        throw notFound('Scheduled job not found');
      }
      return serializeJob(row);
    },
  );

  typed.delete(
    '/jobs/:id',
    {
      schema: {
        tags: ['v1 Jobs'],
        summary: 'Cancel a scheduled or queued job',
        params: jobIdParamsSchema,
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: jobsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request) => {
      const ctx = request.apiKeyContext!;
      return cancelJobForProject(deps, ctx.projectId, ctx.userId, request.params.id);
    },
  );

  // ---- CRONS ----

  typed.put(
    '/crons/:name',
    {
      schema: {
        tags: ['v1 Crons'],
        summary: 'Create or update a recurring cron rule by name',
        params: cronNameParamsSchema,
        body: upsertCronBodySchema,
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: jobsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.apiKeyContext!;
      if (ctx.projectStatus !== 'active') {
        throw projectNotActive(ctx.projectStatus);
      }

      const { created, rule, nextRunAt } = await upsertCronForProject(
        deps,
        ctx.projectId,
        request.params.name,
        request.body,
      );
      return reply.code(created ? 201 : 200).send(serializeCron(rule, nextRunAt));
    },
  );

  typed.get(
    '/crons',
    {
      schema: {
        tags: ['v1 Crons'],
        summary: 'List active and paused cron rules for the project',
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: readsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request) => {
      const ctx = request.apiKeyContext!;
      const rows = await deps.db
        .select()
        .from(cronRules)
        .where(and(eq(cronRules.projectId, ctx.projectId), ne(cronRules.status, 'deleted')))
        .orderBy(asc(cronRules.name));

      const items = rows.map((row) => {
        const nextRunAt =
          row.status === 'active'
            ? (() => {
                const check = validateCronAndTimezone(row.cronExpression, row.timezone);
                return check.valid ? check.nextRunAt.toISOString() : null;
              })()
            : null;
        return serializeCron(row, nextRunAt);
      });

      return { items };
    },
  );

  typed.patch(
    '/crons/:name',
    {
      schema: {
        tags: ['v1 Crons'],
        summary: 'Pause or resume a cron rule',
        params: cronNameParamsSchema,
        body: patchCronBodySchema,
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: jobsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request) => {
      const ctx = request.apiKeyContext!;
      if (request.body.enabled && ctx.projectStatus !== 'active') {
        throw projectNotActive(ctx.projectStatus);
      }
      const { rule, nextRunAt } = await patchCronStatusForProject(
        deps,
        ctx.projectId,
        request.params.name,
        request.body.enabled,
      );
      return serializeCron(rule, nextRunAt);
    },
  );

  typed.delete(
    '/crons/:name',
    {
      schema: {
        tags: ['v1 Crons'],
        summary: 'Delete a cron rule',
        params: cronNameParamsSchema,
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: jobsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request) => {
      const ctx = request.apiKeyContext!;
      return deleteCronForProject(deps, ctx.projectId, request.params.name);
    },
  );

  // ---- BROADCASTS ----

  typed.post(
    '/broadcasts',
    {
      schema: {
        tags: ['v1 Broadcasts'],
        summary: 'Create and start a safe rate-limited broadcast campaign',
        body: createBroadcastBodySchema,
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: broadcastsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request, reply) => {
      const ctx = request.apiKeyContext!;
      if (ctx.projectStatus !== 'active') {
        throw projectNotActive(ctx.projectStatus);
      }

      const body = request.body;
      const cleanPayload = validateTelegramPayload(body.method, body.payload);

      if (body.idempotencyKey) {
        const [existing] = await deps.db
          .select()
          .from(broadcasts)
          .where(
            and(
              eq(broadcasts.projectId, ctx.projectId),
              eq(broadcasts.idempotencyKey, body.idempotencyKey),
            ),
          )
          .limit(1);

        if (existing) {
          return reply.code(200).send({
            id: existing.id,
            status: existing.status,
            totalCount: existing.totalCount,
            skippedBlockedCount: existing.skippedBlockedCount,
            deduplicated: true,
          });
        }
      }

      const uniqueChatIds = Array.from(new Set(body.chatIds));
      let eligibleChatIds = uniqueChatIds;
      let skippedBlockedCount = 0;

      if (body.skipBlocked && uniqueChatIds.length > 0) {
        const blockedSet = new Set<string>();
        for (let i = 0; i < uniqueChatIds.length; i += BLOCKED_LOOKUP_CHUNK_SIZE) {
          const chunk = uniqueChatIds.slice(i, i + BLOCKED_LOOKUP_CHUNK_SIZE);
          const blockedRows = await deps.db
            .select({ chatId: blockedChats.chatId })
            .from(blockedChats)
            .where(
              and(eq(blockedChats.projectId, ctx.projectId), inArray(blockedChats.chatId, chunk)),
            );
          for (const row of blockedRows) {
            blockedSet.add(row.chatId);
          }
        }

        if (blockedSet.size > 0) {
          eligibleChatIds = uniqueChatIds.filter((id) => !blockedSet.has(id));
          skippedBlockedCount = uniqueChatIds.length - eligibleChatIds.length;
        }
      }

      const now = new Date();

      // Edge case: all recipients were skipped as blocked -> immediately completed, 0 quota
      if (eligibleChatIds.length === 0) {
        try {
          const [completedBc] = await deps.db
            .insert(broadcasts)
            .values({
              projectId: ctx.projectId,
              idempotencyKey: body.idempotencyKey ?? null,
              name: body.name ?? null,
              method: body.method,
              payload: cleanPayload,
              status: 'completed',
              totalCount: 0,
              skippedBlockedCount,
              reservedQuota: 0,
              startedAt: now,
              finishedAt: now,
              createdAt: now,
            })
            .returning();

          return reply.code(201).send({
            id: completedBc!.id,
            status: 'completed',
            totalCount: 0,
            skippedBlockedCount,
            deduplicated: false,
          });
        } catch (err) {
          if (body.idempotencyKey && isPgUniqueViolation(err)) {
            const [winner] = await deps.db
              .select()
              .from(broadcasts)
              .where(
                and(
                  eq(broadcasts.projectId, ctx.projectId),
                  eq(broadcasts.idempotencyKey, body.idempotencyKey),
                ),
              )
              .limit(1);
            if (winner) {
              return reply.code(200).send({
                id: winner.id,
                status: winner.status,
                totalCount: winner.totalCount,
                skippedBlockedCount: winner.skippedBlockedCount,
                deduplicated: true,
              });
            }
          }
          throw err;
        }
      }

      const reservation = await deps.quota.reserve(ctx.userId, eligibleChatIds.length, now);
      if (!reservation.allowed) {
        throw quotaExceeded(reservation.usedCount, reservation.monthlyLimit);
      }

      let createdBroadcast: typeof broadcasts.$inferSelect;
      try {
        createdBroadcast = await deps.db.transaction(async (tx) => {
          const [bc] = await tx
            .insert(broadcasts)
            .values({
              projectId: ctx.projectId,
              idempotencyKey: body.idempotencyKey ?? null,
              name: body.name ?? null,
              method: body.method,
              payload: cleanPayload,
              status: 'pending',
              totalCount: eligibleChatIds.length,
              skippedBlockedCount,
              reservedQuota: eligibleChatIds.length,
              createdAt: now,
            })
            .returning();

          // Insert recipients strictly in chunks of 1,000 rows per SECURITY_RULES.md
          for (let i = 0; i < eligibleChatIds.length; i += RECIPIENT_INSERT_CHUNK_SIZE) {
            const chunk = eligibleChatIds.slice(i, i + RECIPIENT_INSERT_CHUNK_SIZE);
            await tx.insert(broadcastRecipients).values(
              chunk.map((chatId) => ({
                broadcastId: bc!.id,
                chatId,
                status: 'pending' as const,
                updatedAt: now,
              })),
            );
          }

          return bc!;
        });
      } catch (err) {
        await deps.quota.refund(ctx.userId, eligibleChatIds.length, now);
        if (body.idempotencyKey && isPgUniqueViolation(err)) {
          const [winner] = await deps.db
            .select()
            .from(broadcasts)
            .where(
              and(
                eq(broadcasts.projectId, ctx.projectId),
                eq(broadcasts.idempotencyKey, body.idempotencyKey),
              ),
            )
            .limit(1);
          if (winner) {
            return reply.code(200).send({
              id: winner.id,
              status: winner.status,
              totalCount: winner.totalCount,
              skippedBlockedCount: winner.skippedBlockedCount,
              deduplicated: true,
            });
          }
        }
        throw err;
      }

      try {
        await deps.queue.send(
          QUEUE_BROADCAST_RUN,
          { broadcastId: createdBroadcast.id },
          {
            singletonKey: `broadcast:${createdBroadcast.id}`,
            expireInSeconds: 300,
          },
        );
      } catch (err) {
        await deps.db
          .update(broadcasts)
          .set({
            status: 'failed',
            reservedQuota: 0,
            finishedAt: new Date(),
          })
          .where(eq(broadcasts.id, createdBroadcast.id));
        await deps.quota.refund(ctx.userId, eligibleChatIds.length, now);
        throw err;
      }

      return reply.code(201).send({
        id: createdBroadcast.id,
        status: createdBroadcast.status,
        totalCount: createdBroadcast.totalCount,
        skippedBlockedCount: createdBroadcast.skippedBlockedCount,
        deduplicated: false,
      });
    },
  );

  typed.get(
    '/broadcasts',
    {
      schema: {
        tags: ['v1 Broadcasts'],
        summary: 'List broadcasts for the project',
        querystring: listBroadcastsQuerySchema,
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: readsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request) => {
      const ctx = request.apiKeyContext!;
      const { limit, cursor } = request.query;

      const conditions = [eq(broadcasts.projectId, ctx.projectId)];
      if (cursor) {
        const [cursorRow] = await deps.db
          .select({ id: broadcasts.id, createdAt: broadcasts.createdAt })
          .from(broadcasts)
          .where(and(eq(broadcasts.id, cursor), eq(broadcasts.projectId, ctx.projectId)))
          .limit(1);
        if (!cursorRow) {
          return { items: [], nextCursor: null };
        }
        const cursorCond = or(
          lt(broadcasts.createdAt, cursorRow.createdAt),
          and(eq(broadcasts.createdAt, cursorRow.createdAt), lt(broadcasts.id, cursorRow.id)),
        );
        if (cursorCond) {
          conditions.push(cursorCond);
        }
      }

      const rows = await deps.db
        .select()
        .from(broadcasts)
        .where(and(...conditions))
        .orderBy(desc(broadcasts.createdAt), desc(broadcasts.id))
        .limit(limit + 1);

      const hasMore = rows.length > limit;
      const items = (hasMore ? rows.slice(0, limit) : rows).map(serializeBroadcast);
      return {
        items,
        nextCursor: hasMore ? items[items.length - 1]!.id : null,
      };
    },
  );

  typed.get(
    '/broadcasts/:id',
    {
      schema: {
        tags: ['v1 Broadcasts'],
        summary: 'Get status and delivery counts of a broadcast',
        params: broadcastIdParamsSchema,
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: readsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request) => {
      const ctx = request.apiKeyContext!;
      const [row] = await deps.db
        .select()
        .from(broadcasts)
        .where(and(eq(broadcasts.id, request.params.id), eq(broadcasts.projectId, ctx.projectId)))
        .limit(1);

      if (!row) {
        throw notFound('Broadcast not found');
      }
      return serializeBroadcast(row);
    },
  );

  typed.post(
    '/broadcasts/:id/cancel',
    {
      schema: {
        tags: ['v1 Broadcasts'],
        summary: 'Cancel an active broadcast and refund remaining quota',
        params: broadcastIdParamsSchema,
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: jobsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request) => {
      const ctx = request.apiKeyContext!;
      return cancelBroadcastForProject(deps, ctx.projectId, ctx.userId, request.params.id);
    },
  );

  // ---- BLOCKED CHATS ----

  typed.get(
    '/blocked-chats',
    {
      schema: {
        tags: ['v1 Blocked Chats'],
        summary: 'List chats that returned HTTP 403 Forbidden',
        querystring: listBlockedChatsQuerySchema,
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: readsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request) => {
      const ctx = request.apiKeyContext!;
      const { since, limit, cursor } = request.query;

      const conditions = [eq(blockedChats.projectId, ctx.projectId)];
      if (since) {
        conditions.push(gte(blockedChats.blockedAt, new Date(since)));
      }
      if (cursor) {
        conditions.push(gt(blockedChats.chatId, cursor));
      }

      const rows = await deps.db
        .select()
        .from(blockedChats)
        .where(and(...conditions))
        .orderBy(asc(blockedChats.chatId))
        .limit(limit + 1);

      const hasMore = rows.length > limit;
      const items = (hasMore ? rows.slice(0, limit) : rows).map((r) => ({
        chatId: r.chatId,
        reason: r.reason,
        blockedAt: r.blockedAt.toISOString(),
      }));

      return {
        items,
        nextCursor: hasMore ? items[items.length - 1]!.chatId : null,
      };
    },
  );

  typed.delete(
    '/blocked-chats/:chatId',
    {
      schema: {
        tags: ['v1 Blocked Chats'],
        summary: 'Remove a chat from the blocked list (e.g., when user restarts the bot)',
        params: blockedChatParamsSchema,
      },
      config: {
        rateLimit: {
          hook: 'preValidation',
          max: jobsLimit,
          timeWindow: '1 minute',
          keyGenerator: rateLimitKeyByApiKey,
        },
      },
    },
    async (request) => {
      const ctx = request.apiKeyContext!;
      await deps.db
        .delete(blockedChats)
        .where(
          and(
            eq(blockedChats.projectId, ctx.projectId),
            eq(blockedChats.chatId, request.params.chatId),
          ),
        );

      return { chatId: request.params.chatId, unblocked: true };
    },
  );
}
