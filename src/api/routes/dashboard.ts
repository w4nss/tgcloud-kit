import { Readable } from 'node:stream';
import { and, asc, desc, eq, gt, isNull, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Env } from '../../config/env.js';
import type { AppDatabase } from '../../db/index.js';
import {
  apiKeys,
  blockedChats,
  broadcasts,
  cronRules,
  projects,
  scheduledJobs,
  sessions,
  users,
} from '../../db/schema.js';
import { QUEUE_CRON_TICK, type QueueScheduler } from '../../queue/queues.js';
import type { QuotaService } from '../../queue/quota.js';
import { validateCronAndTimezone } from '../../queue/retry-policy.js';
import { generateApiKey, verifySecretTimingSafe } from '../../security/api-keys.js';
import { encryptBotToken, maskBotToken } from '../../security/crypto.js';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from '../../security/passwords.js';
import type { TelegramClient } from '../../telegram/client.js';
import {
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
  SINGLE_MODE_EMAIL,
  clearSessionCookie,
  createCsrfHook,
  createSessionAuthHook,
  ensureSingleModeUser,
  setSessionCookie,
} from '../auth.js';
import { conflict, forbidden, notFound, unauthorized, validationError } from '../errors.js';
import {
  createApiKeyBodySchema,
  createProjectBodySchema,
  dashboardJobsQuerySchema,
  loginBodySchema,
  projectBroadcastParamsSchema,
  projectCronParamsSchema,
  projectIdParamsSchema,
  projectJobParamsSchema,
  projectKeyParamsSchema,
  registerBodySchema,
  updateProjectBodySchema,
} from '../schemas/dashboard.js';
import { patchCronBodySchema } from '../schemas/v1.js';
import {
  cancelBroadcastForProject,
  cancelJobForProject,
  deleteCronForProject,
  patchCronStatusForProject,
} from '../services/operations.js';

export interface DashboardRoutesDeps {
  db: AppDatabase;
  env: Env;
  masterKey: Buffer;
  telegramClient: TelegramClient;
  queue: QueueScheduler;
  quota: QuotaService;
  authRateLimitMax?: number;
}

const CSV_EXPORT_CHUNK_SIZE = 500;

let dummyPasswordHashPromise: Promise<string> | null = null;
function getDummyPasswordHash(): Promise<string> {
  if (!dummyPasswordHashPromise) {
    dummyPasswordHashPromise = hashPassword('dummy-timing-equalizer-password');
  }
  return dummyPasswordHashPromise;
}

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err === 'object' && err !== null) {
    const code = (err as { code?: unknown }).code;
    if (code === '23505') return true;
    const cause = (err as { cause?: { code?: unknown } }).cause;
    if (cause?.code === '23505') return true;
  }
  return false;
}

function escapeCsvCell(value: string): string {
  // Preserve numeric Telegram chat IDs including negative supergroup/channel IDs (-100...)
  if (/^-?\d+$/.test(value)) {
    return value;
  }
  // Neutralize Excel/Sheets formula injection including leading tab/CR/space bypasses
  const safe = /^[\t\r\n ]*[=+\-@]|^[\t\r]/.test(value) ? `'${value}` : value;
  if (safe.includes(',') || safe.includes('"') || safe.includes('\n') || safe.includes('\r')) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function serializeProject(row: typeof projects.$inferSelect) {
  return {
    id: row.id,
    name: row.name,
    telegramBotId: row.telegramBotId.toString(),
    botUsername: row.botUsername,
    botTokenMasked: row.botTokenMasked,
    status: row.status,
    rateLimitPerSec: row.rateLimitPerSec,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function registerDashboardRoutes(
  app: FastifyInstance,
  deps: DashboardRoutesDeps,
): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  // Derive Secure cookie attribute from APP_ORIGIN scheme so HTTP IP-only self-hosted setups work
  const secureCookie = deps.env.APP_ORIGIN.toLowerCase().startsWith('https://');
  const authenticateSession = createSessionAuthHook(deps.db);
  const enforceCsrf = createCsrfHook(deps.env.APP_ORIGIN);
  const authRateLimitMax = deps.authRateLimitMax ?? 10;

  app.addHook('preHandler', enforceCsrf);

  // ---- PUBLIC CONFIG & AUTH ----

  typed.get(
    '/config',
    {
      schema: {
        tags: ['Dashboard Auth'],
        summary: 'Return dashboard authentication configuration',
      },
    },
    async () => ({
      authMode: deps.env.AUTH_MODE,
      allowRegistration: deps.env.AUTH_MODE === 'multi' && deps.env.ALLOW_REGISTRATION,
      freeMonthlyLimit: deps.env.AUTH_MODE === 'multi' ? deps.env.FREE_MONTHLY_LIMIT : null,
    }),
  );

  typed.post(
    '/auth/register',
    {
      schema: {
        tags: ['Dashboard Auth'],
        summary: 'Register a new Cloud account (AUTH_MODE=multi only)',
        body: registerBodySchema,
      },
      config: {
        rateLimit: {
          max: authRateLimitMax,
          timeWindow: '15 minutes',
        },
      },
    },
    async (request, reply) => {
      if (deps.env.AUTH_MODE !== 'multi') {
        throw forbidden('Registration is disabled in AUTH_MODE=single', 'REGISTRATION_DISABLED');
      }
      if (!deps.env.ALLOW_REGISTRATION) {
        throw forbidden('Public registration is currently closed', 'REGISTRATION_CLOSED');
      }

      const { email, password } = request.body;
      if (email.trim().toLowerCase() === SINGLE_MODE_EMAIL) {
        throw conflict('Account with this email already exists', 'EMAIL_TAKEN');
      }

      const existing = await deps.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      if (existing.length > 0) {
        throw conflict('Account with this email already exists', 'EMAIL_TAKEN');
      }

      const passwordHash = await hashPassword(password);
      let user: { id: string; email: string; monthlyLimit: number };
      try {
        const [inserted] = await deps.db
          .insert(users)
          .values({
            email,
            passwordHash,
            monthlyLimit: deps.env.FREE_MONTHLY_LIMIT,
          })
          .returning({ id: users.id, email: users.email, monthlyLimit: users.monthlyLimit });
        user = inserted!;
      } catch (err) {
        if (isPgUniqueViolation(err)) {
          throw conflict('Account with this email already exists', 'EMAIL_TAKEN');
        }
        throw err;
      }

      const session = generateSessionToken();
      await deps.db.insert(sessions).values({
        userId: user.id,
        tokenHash: session.tokenHash,
        expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      });

      setSessionCookie(reply, session.rawToken, secureCookie);
      return reply.code(201).send({
        user: {
          id: user.id,
          email: user.email,
          monthlyLimit: user.monthlyLimit,
        },
      });
    },
  );

  typed.post(
    '/auth/login',
    {
      schema: {
        tags: ['Dashboard Auth'],
        summary: 'Log in to dashboard (ADMIN_SECRET in single mode, email+password in multi mode)',
        body: loginBodySchema,
      },
      config: {
        rateLimit: {
          max: authRateLimitMax,
          timeWindow: '15 minutes',
        },
      },
    },
    async (request, reply) => {
      let userId: string;
      let email: string;
      let monthlyLimit: number;

      if (deps.env.AUTH_MODE === 'single') {
        const providedSecret = request.body.secret;
        if (
          !providedSecret ||
          !deps.env.ADMIN_SECRET ||
          !verifySecretTimingSafe(deps.env.ADMIN_SECRET, providedSecret)
        ) {
          throw unauthorized('Invalid admin secret');
        }
        userId = await ensureSingleModeUser(deps.db, deps.env.FREE_MONTHLY_LIMIT);
        email = SINGLE_MODE_EMAIL;
        monthlyLimit = deps.env.FREE_MONTHLY_LIMIT;
      } else {
        const { email: inputEmail, password } = request.body;
        if (!inputEmail || !password) {
          throw validationError('Email and password are required');
        }
        if (inputEmail.trim().toLowerCase() === SINGLE_MODE_EMAIL) {
          // Equalize timing and permanently block login to the synthetic single-mode account
          await verifyPassword(password, await getDummyPasswordHash());
          throw unauthorized('Invalid email or password');
        }
        const [user] = await deps.db
          .select()
          .from(users)
          .where(eq(users.email, inputEmail))
          .limit(1);

        if (!user) {
          await verifyPassword(password, await getDummyPasswordHash());
          throw unauthorized('Invalid email or password');
        }
        if (!(await verifyPassword(password, user.passwordHash))) {
          throw unauthorized('Invalid email or password');
        }
        userId = user.id;
        email = user.email;
        monthlyLimit = user.monthlyLimit;
      }

      const session = generateSessionToken();
      await deps.db.insert(sessions).values({
        userId,
        tokenHash: session.tokenHash,
        expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      });

      setSessionCookie(reply, session.rawToken, secureCookie);
      return {
        user: { id: userId, email, monthlyLimit },
      };
    },
  );

  // Logout is intentionally outside authenticateSession so expired/missing sessions still clear the cookie cleanly
  typed.post(
    '/auth/logout',
    {
      schema: { tags: ['Dashboard Auth'], summary: 'Log out and invalidate current session' },
    },
    async (request, reply) => {
      const rawToken = request.cookies[SESSION_COOKIE_NAME];
      if (rawToken) {
        try {
          const tokenHash = hashSessionToken(rawToken);
          await deps.db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
        } catch {
          // Best-effort cleanup; always clear client cookie
        }
      }
      clearSessionCookie(reply, secureCookie);
      return { ok: true };
    },
  );

  // ---- AUTHENTICATED DASHBOARD ROUTES ----

  await app.register(async (authed) => {
    const t = authed.withTypeProvider<ZodTypeProvider>();
    authed.addHook('preHandler', authenticateSession);

    async function getOwnedProject(userId: string, projectId: string) {
      const [project] = await deps.db
        .select()
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
        .limit(1);
      if (!project) {
        throw notFound('Project not found');
      }
      return project;
    }

    t.get(
      '/me',
      {
        schema: { tags: ['Dashboard Auth'], summary: 'Get current user profile and monthly quota' },
      },
      async (request) => {
        const user = request.sessionUser!;
        const quotaStatus = await deps.quota.getStatus(user.userId);
        return {
          id: user.userId,
          email: user.email,
          authMode: deps.env.AUTH_MODE,
          monthlyLimit: deps.env.AUTH_MODE === 'single' ? null : quotaStatus.monthlyLimit,
          monthlyUsed: quotaStatus.usedCount,
          yearMonth: quotaStatus.yearMonth,
        };
      },
    );

    // ---- PROJECTS ----

    t.get(
      '/projects',
      {
        schema: { tags: ['Dashboard Projects'], summary: 'List projects owned by current user' },
      },
      async (request) => {
        const user = request.sessionUser!;
        const rows = await deps.db
          .select()
          .from(projects)
          .where(eq(projects.userId, user.userId))
          .orderBy(desc(projects.createdAt));
        return { items: rows.map(serializeProject) };
      },
    );

    t.post(
      '/projects',
      {
        schema: {
          tags: ['Dashboard Projects'],
          summary: 'Create a project (validates BOT_TOKEN via getMe, returns one-time API key)',
          body: createProjectBodySchema,
        },
      },
      async (request, reply) => {
        const user = request.sessionUser!;
        const { name, botToken, rateLimitPerSec } = request.body;

        let botInfo;
        try {
          botInfo = await deps.telegramClient.getMe(botToken);
        } catch (err) {
          throw validationError(
            err instanceof Error ? err.message : 'Could not verify BOT_TOKEN via Telegram getMe',
          );
        }

        const encrypted = encryptBotToken(botToken, deps.masterKey);
        const masked = maskBotToken(botToken);
        const generatedKey = generateApiKey();
        const now = new Date();

        const created = await deps.db.transaction(async (tx) => {
          const [proj] = await tx
            .insert(projects)
            .values({
              userId: user.userId,
              name,
              telegramBotId: botInfo.id,
              botUsername: botInfo.username,
              botTokenEncrypted: encrypted.encrypted,
              botTokenIv: encrypted.iv,
              botTokenTag: encrypted.tag,
              botTokenMasked: masked,
              status: 'active',
              rateLimitPerSec,
              createdAt: now,
              updatedAt: now,
            })
            .returning();

          const [keyRow] = await tx
            .insert(apiKeys)
            .values({
              projectId: proj!.id,
              name: 'Default key',
              keyPrefix: generatedKey.keyPrefix,
              keyHash: generatedKey.keyHash,
              createdAt: now,
            })
            .returning();

          return { proj: proj!, keyRow: keyRow! };
        });

        return reply.code(201).send({
          project: serializeProject(created.proj),
          apiKey: {
            id: created.keyRow.id,
            name: created.keyRow.name,
            keyPrefix: created.keyRow.keyPrefix,
            rawKey: generatedKey.rawKey,
          },
        });
      },
    );

    t.patch(
      '/projects/:id',
      {
        schema: {
          tags: ['Dashboard Projects'],
          summary: 'Update project settings or rotate BOT_TOKEN (re-verifies via getMe)',
          params: projectIdParamsSchema,
          body: updateProjectBodySchema,
        },
      },
      async (request) => {
        const user = request.sessionUser!;
        const project = await getOwnedProject(user.userId, request.params.id);
        const body = request.body;

        const patch: Partial<typeof projects.$inferInsert> = {
          updatedAt: new Date(),
        };

        if (body.name !== undefined) patch.name = body.name;
        if (body.rateLimitPerSec !== undefined) patch.rateLimitPerSec = body.rateLimitPerSec;
        if (body.status !== undefined) {
          if (project.status === 'invalid_token' && !body.botToken) {
            throw validationError('Provide a valid botToken to reactivate an invalid_token project');
          }
          patch.status = body.status;
        }

        if (body.botToken !== undefined) {
          let botInfo;
          try {
            botInfo = await deps.telegramClient.getMe(body.botToken);
          } catch (err) {
            throw validationError(
              err instanceof Error ? err.message : 'Invalid Telegram BOT_TOKEN',
            );
          }
          const enc = encryptBotToken(body.botToken, deps.masterKey);
          patch.telegramBotId = botInfo.id;
          patch.botUsername = botInfo.username;
          patch.botTokenEncrypted = enc.encrypted;
          patch.botTokenIv = enc.iv;
          patch.botTokenTag = enc.tag;
          patch.botTokenMasked = maskBotToken(body.botToken);
          // Automatically recover invalid_token -> active on successful getMe
          if (project.status === 'invalid_token' && body.status === undefined) {
            patch.status = 'active';
          }
        }

        const [updated] = await deps.db
          .update(projects)
          .set(patch)
          .where(and(eq(projects.id, project.id), eq(projects.userId, user.userId)))
          .returning();

        return { project: serializeProject(updated!) };
      },
    );

    t.delete(
      '/projects/:id',
      {
        schema: {
          tags: ['Dashboard Projects'],
          summary: 'Delete project and unschedule its cron rules',
          params: projectIdParamsSchema,
        },
      },
      async (request) => {
        const user = request.sessionUser!;
        const project = await getOwnedProject(user.userId, request.params.id);

        const activeCrons = await deps.db
          .select({ id: cronRules.id })
          .from(cronRules)
          .where(and(eq(cronRules.projectId, project.id), ne(cronRules.status, 'deleted')));

        for (const cr of activeCrons) {
          await deps.queue.unschedule(QUEUE_CRON_TICK, cr.id);
        }

        await deps.db
          .delete(projects)
          .where(and(eq(projects.id, project.id), eq(projects.userId, user.userId)));

        return { id: project.id, deleted: true };
      },
    );

    // ---- API KEYS ----

    t.get(
      '/projects/:id/keys',
      {
        schema: {
          tags: ['Dashboard Keys'],
          summary: 'List active API keys for a project',
          params: projectIdParamsSchema,
        },
      },
      async (request) => {
        const user = request.sessionUser!;
        const project = await getOwnedProject(user.userId, request.params.id);

        const rows = await deps.db
          .select({
            id: apiKeys.id,
            name: apiKeys.name,
            keyPrefix: apiKeys.keyPrefix,
            lastUsedAt: apiKeys.lastUsedAt,
            createdAt: apiKeys.createdAt,
          })
          .from(apiKeys)
          .where(and(eq(apiKeys.projectId, project.id), isNull(apiKeys.revokedAt)))
          .orderBy(desc(apiKeys.createdAt));

        return {
          items: rows.map((r) => ({
            ...r,
            lastUsedAt: r.lastUsedAt ? r.lastUsedAt.toISOString() : null,
            createdAt: r.createdAt.toISOString(),
          })),
        };
      },
    );

    t.post(
      '/projects/:id/keys',
      {
        schema: {
          tags: ['Dashboard Keys'],
          summary: 'Issue a new API key (rawKey shown once)',
          params: projectIdParamsSchema,
          body: createApiKeyBodySchema,
        },
      },
      async (request, reply) => {
        const user = request.sessionUser!;
        const project = await getOwnedProject(user.userId, request.params.id);
        const generated = generateApiKey();

        const [row] = await deps.db
          .insert(apiKeys)
          .values({
            projectId: project.id,
            name: request.body.name,
            keyPrefix: generated.keyPrefix,
            keyHash: generated.keyHash,
          })
          .returning();

        return reply.code(201).send({
          id: row!.id,
          name: row!.name,
          keyPrefix: row!.keyPrefix,
          rawKey: generated.rawKey,
          createdAt: row!.createdAt.toISOString(),
        });
      },
    );

    t.delete(
      '/projects/:id/keys/:keyId',
      {
        schema: {
          tags: ['Dashboard Keys'],
          summary: 'Revoke an API key',
          params: projectKeyParamsSchema,
        },
      },
      async (request) => {
        const user = request.sessionUser!;
        const project = await getOwnedProject(user.userId, request.params.id);

        const updated = await deps.db
          .update(apiKeys)
          .set({ revokedAt: new Date() })
          .where(
            and(
              eq(apiKeys.id, request.params.keyId),
              eq(apiKeys.projectId, project.id),
              isNull(apiKeys.revokedAt),
            ),
          )
          .returning({ id: apiKeys.id });

        if (updated.length === 0) {
          throw notFound('API key not found');
        }
        return { id: request.params.keyId, revoked: true };
      },
    );

    // ---- PROJECT JOBS / CRONS / BROADCASTS / BLOCKED CSV ----

    t.get(
      '/projects/:id/jobs',
      {
        schema: {
          tags: ['Dashboard Operations'],
          summary: 'List recent jobs for a project',
          params: projectIdParamsSchema,
          querystring: dashboardJobsQuerySchema,
        },
      },
      async (request) => {
        const user = request.sessionUser!;
        const project = await getOwnedProject(user.userId, request.params.id);
        const { status, limit } = request.query;

        const conditions = [eq(scheduledJobs.projectId, project.id)];
        if (status) conditions.push(eq(scheduledJobs.status, status));

        const rows = await deps.db
          .select()
          .from(scheduledJobs)
          .where(and(...conditions))
          .orderBy(desc(scheduledJobs.createdAt))
          .limit(limit);

        return {
          items: rows.map((row) => ({
            id: row.id,
            source: row.source,
            method: row.method,
            chatId: row.chatId,
            status: row.status,
            attempts: row.attempts,
            runAt: row.runAt.toISOString(),
            lastErrorCode: row.lastErrorCode,
            lastErrorMessage: row.lastErrorMessage,
            telegramMessageId:
              row.telegramMessageId !== null ? row.telegramMessageId.toString() : null,
            executedAt: row.executedAt ? row.executedAt.toISOString() : null,
            createdAt: row.createdAt.toISOString(),
          })),
        };
      },
    );

    t.delete(
      '/projects/:id/jobs/:jobId',
      {
        schema: {
          tags: ['Dashboard Operations'],
          summary: 'Cancel a scheduled job from dashboard',
          params: projectJobParamsSchema,
        },
      },
      async (request) => {
        const user = request.sessionUser!;
        const project = await getOwnedProject(user.userId, request.params.id);
        return cancelJobForProject(deps, project.id, user.userId, request.params.jobId);
      },
    );

    t.get(
      '/projects/:id/crons',
      {
        schema: {
          tags: ['Dashboard Operations'],
          summary: 'List cron rules for a project',
          params: projectIdParamsSchema,
        },
      },
      async (request) => {
        const user = request.sessionUser!;
        const project = await getOwnedProject(user.userId, request.params.id);
        const rows = await deps.db
          .select()
          .from(cronRules)
          .where(and(eq(cronRules.projectId, project.id), ne(cronRules.status, 'deleted')))
          .orderBy(asc(cronRules.name));

        return {
          items: rows.map((row) => {
            const nextRunAt =
              row.status === 'active'
                ? (() => {
                    const check = validateCronAndTimezone(row.cronExpression, row.timezone);
                    return check.valid ? check.nextRunAt.toISOString() : null;
                  })()
                : null;
            return {
              id: row.id,
              name: row.name,
              cron: row.cronExpression,
              timezone: row.timezone,
              chatId: row.chatId,
              method: row.method,
              enabled: row.status === 'active',
              status: row.status,
              nextRunAt,
              lastTriggeredAt: row.lastTriggeredAt ? row.lastTriggeredAt.toISOString() : null,
            };
          }),
        };
      },
    );

    t.patch(
      '/projects/:id/crons/:name',
      {
        schema: {
          tags: ['Dashboard Operations'],
          summary: 'Pause or resume a cron rule from dashboard',
          params: projectCronParamsSchema,
          body: patchCronBodySchema,
        },
      },
      async (request) => {
        const user = request.sessionUser!;
        const project = await getOwnedProject(user.userId, request.params.id);
        const { rule, nextRunAt } = await patchCronStatusForProject(
          deps,
          project.id,
          request.params.name,
          request.body.enabled,
        );
        return {
          id: rule.id,
          name: rule.name,
          status: rule.status,
          enabled: rule.status === 'active',
          nextRunAt,
        };
      },
    );

    t.delete(
      '/projects/:id/crons/:name',
      {
        schema: {
          tags: ['Dashboard Operations'],
          summary: 'Delete a cron rule from dashboard',
          params: projectCronParamsSchema,
        },
      },
      async (request) => {
        const user = request.sessionUser!;
        const project = await getOwnedProject(user.userId, request.params.id);
        return deleteCronForProject(deps, project.id, request.params.name);
      },
    );

    t.get(
      '/projects/:id/broadcasts',
      {
        schema: {
          tags: ['Dashboard Operations'],
          summary: 'List broadcasts for a project',
          params: projectIdParamsSchema,
        },
      },
      async (request) => {
        const user = request.sessionUser!;
        const project = await getOwnedProject(user.userId, request.params.id);
        const rows = await deps.db
          .select()
          .from(broadcasts)
          .where(eq(broadcasts.projectId, project.id))
          .orderBy(desc(broadcasts.createdAt))
          .limit(50);

        return {
          items: rows.map((row) => ({
            id: row.id,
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
          })),
        };
      },
    );

    t.post(
      '/projects/:id/broadcasts/:bId/cancel',
      {
        schema: {
          tags: ['Dashboard Operations'],
          summary: 'Cancel a running broadcast from dashboard',
          params: projectBroadcastParamsSchema,
        },
      },
      async (request) => {
        const user = request.sessionUser!;
        const project = await getOwnedProject(user.userId, request.params.id);
        return cancelBroadcastForProject(deps, project.id, user.userId, request.params.bId);
      },
    );

    t.get(
      '/projects/:id/blocked-chats.csv',
      {
        schema: {
          tags: ['Dashboard Operations'],
          summary: 'Download blocked chats as CSV',
          params: projectIdParamsSchema,
        },
      },
      async (request, reply) => {
        const user = request.sessionUser!;
        const project = await getOwnedProject(user.userId, request.params.id);

        async function* generateCsv(): AsyncGenerator<string> {
          yield 'chat_id,reason,blocked_at\n';
          let lastChatId: string | null = null;

          while (true) {
            const conditions = [eq(blockedChats.projectId, project.id)];
            if (lastChatId !== null) {
              conditions.push(gt(blockedChats.chatId, lastChatId));
            }
            const chunk = await deps.db
              .select()
              .from(blockedChats)
              .where(and(...conditions))
              .orderBy(asc(blockedChats.chatId))
              .limit(CSV_EXPORT_CHUNK_SIZE);

            if (chunk.length === 0) break;

            let out = '';
            for (const row of chunk) {
              out +=
                [
                  escapeCsvCell(row.chatId),
                  escapeCsvCell(row.reason),
                  escapeCsvCell(row.blockedAt.toISOString()),
                ].join(',') + '\n';
            }
            yield out;

            lastChatId = chunk[chunk.length - 1]!.chatId;
            if (chunk.length < CSV_EXPORT_CHUNK_SIZE) break;
          }
        }

        reply
          .header('content-type', 'text/csv; charset=utf-8')
          .header('content-disposition', `attachment; filename="blocked-chats-${project.id}.csv"`);
        return reply.send(Readable.from(generateCsv()));
      },
    );
  });
}
