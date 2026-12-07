import { readFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureSingleModeUser, SINGLE_MODE_EMAIL } from '../src/api/auth.js';
import { createServer } from '../src/api/server.js';
import { parseEnv } from '../src/config/env.js';
import type { AppDatabase } from '../src/db/index.js';
import {
  blockedChats,
  broadcasts,
  monthlyUsage,
  scheduledJobs,
  schema,
} from '../src/db/schema.js';
import { createLogger } from '../src/logger.js';
import { processBroadcast } from '../src/queue/broadcast-worker.js';
import { handleCronTick } from '../src/queue/cron-worker.js';
import { executeScheduledJob, recoverStuckScheduledJobs } from '../src/queue/job-executor.js';
import type {
  QueueScheduleOptions,
  QueueScheduler,
  QueueSendOptions,
} from '../src/queue/queues.js';
import { QuotaService } from '../src/queue/quota.js';
import { parseMasterKey } from '../src/security/crypto.js';
import { TelegramClient } from '../src/telegram/client.js';
import { TelegramDispatcher } from '../src/telegram/dispatcher.js';

const MASTER_KEY_HEX = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TOKEN_A = '7100000001:AAH_ProjectA_SecretToken_1234567890';
const TOKEN_B = '7200000002:AAH_ProjectB_SecretToken_0987654321';
const TOKEN_A_NEW = '7100000001:AAH_ProjectA_RotatedToken_555555555';

class FakeQueue implements QueueScheduler {
  sent: Array<{ queue: string; data: object; options?: QueueSendOptions; id: string }> = [];
  cancelled: Array<{ queue: string; jobId: string }> = [];
  schedules = new Map<string, { queue: string; cron: string; data: object; options: QueueScheduleOptions }>();
  private seq = 0;

  async send(queueName: string, data: object, options?: QueueSendOptions): Promise<string> {
    const id = `boss-job-${++this.seq}`;
    this.sent.push({ queue: queueName, data, options, id });
    return id;
  }

  async cancel(queueName: string, jobId: string): Promise<void> {
    this.cancelled.push({ queue: queueName, jobId });
  }

  async schedule(
    queueName: string,
    cron: string,
    data: object,
    options: QueueScheduleOptions,
  ): Promise<void> {
    this.schedules.set(`${queueName}:${options.key}`, { queue: queueName, cron, data, options });
  }

  async unschedule(queueName: string, key: string): Promise<void> {
    this.schedules.delete(`${queueName}:${key}`);
  }
}

async function createPgliteDb(): Promise<{ pglite: PGlite; db: AppDatabase }> {
  const pglite = new PGlite();
  const migrationSql = readFileSync(
    resolve(process.cwd(), 'drizzle/0000_quick_famine.sql'),
    'utf8',
  );
  const statements = migrationSql
    .split('--> statement-breakpoint')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const stmt of statements) {
    await pglite.exec(stmt);
  }
  const db = drizzle(pglite, { schema }) as unknown as AppDatabase;
  return { pglite, db };
}

function extractCookie(setCookieHeader: string | string[] | undefined): string {
  const first = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  if (!first) throw new Error('Expected Set-Cookie header');
  return first.split(';')[0]!;
}

describe('End-to-end API, Security, Quotas & Worker Integration (Real Postgres via PGlite)', () => {
  let tgServer: Server;
  let tgBaseUrl: string;
  let tgCalls: Array<{ path: string; body: Record<string, unknown> }> = [];
  let tgHandler: (
    path: string,
    body: Record<string, unknown>,
  ) => { status: number; json: Record<string, unknown> };

  beforeAll(async () => {
    tgHandler = (path) => {
      if (path.endsWith('/getMe')) {
        const botId = path.includes(TOKEN_B) ? 7200000002 : 7100000001;
        return {
          status: 200,
          json: {
            ok: true,
            result: { id: botId, is_bot: true, first_name: 'TestBot', username: `bot_${botId}` },
          },
        };
      }
      return { status: 200, json: { ok: true, result: { message_id: 42 } } };
    };

    tgServer = createHttpServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        const path = req.url ?? '';
        tgCalls.push({ path, body });
        const out = tgHandler(path, body);
        res.writeHead(out.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(out.json));
      });
    });

    await new Promise<void>((r) => tgServer.listen(0, '127.0.0.1', () => r()));
    tgBaseUrl = `http://127.0.0.1:${(tgServer.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r, rej) => tgServer.close((e) => (e ? rej(e) : r())));
  });

  beforeEach(() => {
    tgCalls = [];
    tgHandler = (path) => {
      if (path.endsWith('/getMe')) {
        const botId = path.includes(TOKEN_B) ? 7200000002 : 7100000001;
        return {
          status: 200,
          json: {
            ok: true,
            result: { id: botId, is_bot: true, first_name: 'TestBot', username: `bot_${botId}` },
          },
        };
      }
      return { status: 200, json: { ok: true, result: { message_id: 100 + tgCalls.length } } };
    };
  });

  async function setupApp(
    overrides: Record<string, string | undefined> = {},
    jobsPerMin = 60,
    extraRateLimits: { ipPerMin?: number; broadcastsPerMin?: number; readsPerMin?: number } = {},
  ) {
    const { pglite, db } = await createPgliteDb();
    const env = parseEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      APP_ORIGIN: 'http://localhost:3000',
      DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
      ENCRYPTION_MASTER_KEY: MASTER_KEY_HEX,
      AUTH_MODE: 'multi',
      ALLOW_REGISTRATION: 'true',
      FREE_MONTHLY_LIMIT: '10',
      TELEGRAM_API_BASE_URL: tgBaseUrl,
      ...overrides,
    });
    const logger = createLogger({ level: 'silent' });
    const masterKey = parseMasterKey(env.ENCRYPTION_MASTER_KEY);
    const telegramClient = new TelegramClient({ baseUrl: tgBaseUrl });
    const dispatcher = new TelegramDispatcher({
      client: telegramClient,
      privateChatCooldownMs: 0,
      retryAfterPaddingMs: 0,
    });
    const queue = new FakeQueue();
    const quota = new QuotaService(db, env.AUTH_MODE);

    const app = await createServer({
      env,
      db,
      dbHealthcheck: async () => true,
      queueHealthcheck: async () => true,
      queue,
      quota,
      telegramClient,
      masterKey,
      logger,
      v1RateLimits: {
        jobsPerMin,
        broadcastsPerMin: extraRateLimits.broadcastsPerMin ?? 5,
        readsPerMin: extraRateLimits.readsPerMin ?? 120,
        ipPerMin: extraRateLimits.ipPerMin ?? 300,
      },
      authRateLimitMax: 20,
    });

    return { app, pglite, db, queue, quota, dispatcher, masterKey, logger };
  }

  it('serves /health and valid OpenAPI schema at /docs/json', async () => {
    const ctx = await setupApp();
    try {
      const health = await ctx.app.inject({ method: 'GET', url: '/health' });
      expect(health.statusCode).toBe(200);
      expect(health.json()).toMatchObject({ status: 'ok', db: 'ok', queue: 'ok' });

      const spec = await ctx.app.inject({ method: 'GET', url: '/docs/json' });
      expect(spec.statusCode).toBe(200);
      const doc = spec.json() as { openapi: string; paths: Record<string, unknown> };
      expect(doc.openapi).toMatch(/^3\./);
      expect(doc.paths['/v1/jobs']).toBeDefined();
      expect(doc.paths['/v1/broadcasts']).toBeDefined();
      expect(doc.paths['/api/dashboard/projects']).toBeDefined();
    } finally {
      await ctx.app.close();
      await ctx.pglite.close();
    }
  });

  it('enforces CSRF header & Origin check on dashboard mutations and respects ALLOW_REGISTRATION=false', async () => {
    const ctx = await setupApp({ ALLOW_REGISTRATION: 'false' });
    try {
      // Missing X-Requested-With -> 403 CSRF_REQUIRED
      const noCsrf = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/register',
        payload: { email: 'a@example.com', password: 'Password123!' },
      });
      expect(noCsrf.statusCode).toBe(403);
      expect(noCsrf.json().error.code).toBe('CSRF_REQUIRED');

      // Wrong Origin -> 403 CSRF_ORIGIN_MISMATCH
      const badOrigin = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/register',
        headers: { 'x-requested-with': 'tgcloud-kit', origin: 'https://evil.example.com' },
        payload: { email: 'a@example.com', password: 'Password123!' },
      });
      expect(badOrigin.statusCode).toBe(403);
      expect(badOrigin.json().error.code).toBe('CSRF_ORIGIN_MISMATCH');

      // Valid CSRF + ALLOW_REGISTRATION=false -> 403 REGISTRATION_CLOSED
      const closed = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/register',
        headers: { 'x-requested-with': 'tgcloud-kit', origin: 'http://localhost:3000' },
        payload: { email: 'a@example.com', password: 'Password123!' },
      });
      expect(closed.statusCode).toBe(403);
      expect(closed.json().error.code).toBe('REGISTRATION_CLOSED');
    } finally {
      await ctx.app.close();
      await ctx.pglite.close();
    }
  });

  it('enforces multi-tenant isolation for jobs and pg-boss cron keys, plus idempotency', async () => {
    const ctx = await setupApp();
    const dashHeaders = { 'x-requested-with': 'tgcloud-kit' };
    try {
      // Register User A and User B
      const regA = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/register',
        headers: dashHeaders,
        payload: { email: 'alice@example.com', password: 'Password123!' },
      });
      expect(regA.statusCode).toBe(201);
      const cookieA = extractCookie(regA.headers['set-cookie']);

      const regB = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/register',
        headers: dashHeaders,
        payload: { email: 'bob@example.com', password: 'Password123!' },
      });
      expect(regB.statusCode).toBe(201);
      const cookieB = extractCookie(regB.headers['set-cookie']);

      // Create Project A & Project B
      const projARes = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/projects',
        headers: { ...dashHeaders, cookie: cookieA },
        payload: { name: 'Bot A', botToken: TOKEN_A },
      });
      expect(projARes.statusCode).toBe(201);
      const projA = projARes.json();
      expect(projA.project.botTokenMasked).toBe('710000***:AAH***');
      expect(JSON.stringify(projA)).not.toContain(TOKEN_A);
      const keyA: string = projA.apiKey.rawKey;

      const projBRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/projects',
        headers: { ...dashHeaders, cookie: cookieB },
        payload: { name: 'Bot B', botToken: TOKEN_B },
      });
      expect(projBRes.statusCode).toBe(201);
      const keyB: string = projBRes.json().apiKey.rawKey;

      // Idempotency: two POST /v1/jobs with same idempotencyKey produce 1 job and 1 Telegram delivery
      const j1 = await ctx.app.inject({
        method: 'POST',
        url: '/v1/jobs',
        headers: { authorization: `Bearer ${keyA}` },
        payload: {
          chatId: '1001',
          method: 'sendMessage',
          payload: { text: 'Once only' },
          delaySeconds: 0,
          idempotencyKey: 'unique-key-1',
        },
      });
      expect(j1.statusCode).toBe(201);
      expect(j1.json().deduplicated).toBe(false);

      const j2 = await ctx.app.inject({
        method: 'POST',
        url: '/v1/jobs',
        headers: { authorization: `Bearer ${keyA}` },
        payload: {
          chatId: '1001',
          method: 'sendMessage',
          payload: { text: 'Once only' },
          delaySeconds: 0,
          idempotencyKey: 'unique-key-1',
        },
      });
      expect(j2.statusCode).toBe(200);
      expect(j2.json().deduplicated).toBe(true);
      expect(j2.json().id).toBe(j1.json().id);

      // Project B cannot read or cancel Project A's job -> 404
      const crossGet = await ctx.app.inject({
        method: 'GET',
        url: `/v1/jobs/${j1.json().id}`,
        headers: { authorization: `Bearer ${keyB}` },
      });
      expect(crossGet.statusCode).toBe(404);

      const crossDel = await ctx.app.inject({
        method: 'DELETE',
        url: `/v1/jobs/${j1.json().id}`,
        headers: { authorization: `Bearer ${keyB}` },
      });
      expect(crossDel.statusCode).toBe(404);

      // Execute the job once and verify exactly 1 sendMessage hit mock Telegram
      const execRes = await executeScheduledJob(
        {
          db: ctx.db,
          dispatcher: ctx.dispatcher,
          queue: ctx.queue,
          quota: ctx.quota,
          masterKey: ctx.masterKey,
          logger: ctx.logger,
        },
        j1.json().id,
      );
      expect(execRes).toBe('sent');
      const sendCalls = tgCalls.filter((c) => c.path.endsWith('/sendMessage'));
      expect(sendCalls).toHaveLength(1);

      // Both Project A and Project B create cron named "morning-digest" -> isolated pg-boss keys!
      const cronA = await ctx.app.inject({
        method: 'PUT',
        url: '/v1/crons/morning-digest',
        headers: { authorization: `Bearer ${keyA}` },
        payload: {
          cron: '0 9 * * *',
          timezone: 'UTC',
          chatId: '1001',
          method: 'sendMessage',
          payload: { text: 'Morning A' },
        },
      });
      expect(cronA.statusCode).toBe(201);

      const cronB = await ctx.app.inject({
        method: 'PUT',
        url: '/v1/crons/morning-digest',
        headers: { authorization: `Bearer ${keyB}` },
        payload: {
          cron: '0 10 * * *',
          timezone: 'UTC',
          chatId: '2002',
          method: 'sendMessage',
          payload: { text: 'Morning B' },
        },
      });
      expect(cronB.statusCode).toBe(201);

      // Two distinct schedule keys exist in FakeQueue (keyed by rule UUID, not "morning-digest")
      expect(ctx.queue.schedules.size).toBe(2);
      const keys = Array.from(ctx.queue.schedules.values()).map((s) => s.options.key);
      expect(keys).toContain(cronA.json().id);
      expect(keys).toContain(cronB.json().id);
      expect(keys).not.toContain('morning-digest');

      // Cron tick deduplication in same UTC minute
      const fixedTick = new Date('2026-12-08T09:00:15Z');
      const t1 = await handleCronTick(
        { db: ctx.db, queue: ctx.queue, quota: ctx.quota, logger: ctx.logger, now: () => fixedTick },
        cronA.json().id,
      );
      const t2 = await handleCronTick(
        { db: ctx.db, queue: ctx.queue, quota: ctx.quota, logger: ctx.logger, now: () => fixedTick },
        cronA.json().id,
      );
      expect(t1).toBe('enqueued');
      expect(t2).toBe('deduplicated');
    } finally {
      await ctx.app.close();
      await ctx.pglite.close();
    }
  });

  it('handles 403 blocked_chats + skipBlocked + CSV export + unblock, 401 token invalidation & recovery, quotas & broadcast validation', async () => {
    const ctx = await setupApp({ FREE_MONTHLY_LIMIT: '5' });
    const dashHeaders = { 'x-requested-with': 'tgcloud-kit' };
    try {
      const reg = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/register',
        headers: dashHeaders,
        payload: { email: 'owner@example.com', password: 'Password123!' },
      });
      const cookie = extractCookie(reg.headers['set-cookie']);

      const projRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/projects',
        headers: { ...dashHeaders, cookie },
        payload: { name: 'Main Bot', botToken: TOKEN_A },
      });
      const projectId: string = projRes.json().project.id;
      const apiKey: string = projRes.json().apiKey.rawKey;

      // Reject disallowed broadcast method (editMessageText) and SSRF media URL (http://localhost)
      const badBcMethod = await ctx.app.inject({
        method: 'POST',
        url: '/v1/broadcasts',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          chatIds: ['101'],
          method: 'editMessageText',
          payload: { message_id: 1, text: 'nope' },
        },
      });
      expect(badBcMethod.statusCode).toBe(400);

      const badUrl = await ctx.app.inject({
        method: 'POST',
        url: '/v1/jobs',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          chatId: '101',
          method: 'sendPhoto',
          payload: { photo: 'https://127.0.0.1/secret.png' },
          delaySeconds: 0,
        },
      });
      expect(badUrl.statusCode).toBe(400);

      // Run a job where chat 4031 returns 403 Forbidden (bot blocked)
      tgHandler = (path, body) => {
        if (path.endsWith('/getMe')) {
          return {
            status: 200,
            json: { ok: true, result: { id: 7100000001, is_bot: true, first_name: 'Bot', username: 'bot_a' } },
          };
        }
        if (body.chat_id === '4031') {
          return {
            status: 403,
            json: { ok: false, error_code: 403, description: '=Forbidden: bot was blocked by the user' },
          };
        }
        return { status: 200, json: { ok: true, result: { message_id: 500 } } };
      };

      const job403 = await ctx.app.inject({
        method: 'POST',
        url: '/v1/jobs',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          chatId: '4031',
          method: 'sendMessage',
          payload: { text: 'Hi blocked user' },
          delaySeconds: 0,
        },
      });
      expect(job403.statusCode).toBe(201); // Used 1 of 5 quota

      const res403 = await executeScheduledJob(
        {
          db: ctx.db,
          dispatcher: ctx.dispatcher,
          queue: ctx.queue,
          quota: ctx.quota,
          masterKey: ctx.masterKey,
          logger: ctx.logger,
        },
        job403.json().id,
      );
      expect(res403).toBe('blocked');

      // Check GET /v1/blocked-chats and CSV export (including formula injection neutralization)
      const blockedList = await ctx.app.inject({
        method: 'GET',
        url: '/v1/blocked-chats',
        headers: { authorization: `Bearer ${apiKey}` },
      });
      expect(blockedList.statusCode).toBe(200);
      expect(blockedList.json().items).toHaveLength(1);
      expect(blockedList.json().items[0].chatId).toBe('4031');

      const csvRes = await ctx.app.inject({
        method: 'GET',
        url: `/api/dashboard/projects/${projectId}/blocked-chats.csv`,
        headers: { cookie },
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.body).toContain("'=Forbidden: bot was blocked by the user");

      // Broadcast with only blocked chat -> immediately completed, 0 quota consumed
      const allBlockedBc = await ctx.app.inject({
        method: 'POST',
        url: '/v1/broadcasts',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          chatIds: ['4031'],
          method: 'sendMessage',
          payload: { text: 'Skipped' },
          skipBlocked: true,
        },
      });
      expect(allBlockedBc.statusCode).toBe(201);
      expect(allBlockedBc.json()).toMatchObject({
        status: 'completed',
        totalCount: 0,
        skippedBlockedCount: 1,
      });

      // Broadcast for 4 eligible chats (+ 1 blocked skipped) -> consumes remaining 4 of 5 quota
      const bc = await ctx.app.inject({
        method: 'POST',
        url: '/v1/broadcasts',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          chatIds: ['4031', '1001', '1002', '1003', '1004'],
          method: 'sendMessage',
          payload: { text: 'Promo' },
          skipBlocked: true,
        },
      });
      expect(bc.statusCode).toBe(201);
      expect(bc.json()).toMatchObject({ totalCount: 4, skippedBlockedCount: 1 });

      // Quota is now 5/5 -> another job must return 429 QUOTA_EXCEEDED
      const overQuota = await ctx.app.inject({
        method: 'POST',
        url: '/v1/jobs',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { chatId: '1001', method: 'sendMessage', payload: { text: 'Over' }, delaySeconds: 0 },
      });
      expect(overQuota.statusCode).toBe(429);
      expect(overQuota.json().error.code).toBe('QUOTA_EXCEEDED');

      // Cancel the pending broadcast -> refunds 4 quota units!
      const cancelledBc = await ctx.app.inject({
        method: 'POST',
        url: `/v1/broadcasts/${bc.json().id}/cancel`,
        headers: { authorization: `Bearer ${apiKey}` },
      });
      expect(cancelledBc.statusCode).toBe(200);
      expect(cancelledBc.json().refundedQuota).toBe(4);

      // Now simulate 401 Unauthorized on a new broadcast -> marks project invalid_token & stops broadcast
      tgHandler = (path) => {
        if (path.endsWith('/getMe')) {
          return {
            status: 200,
            json: { ok: true, result: { id: 7100000001, is_bot: true, first_name: 'Bot', username: 'bot_a' } },
          };
        }
        return { status: 401, json: { ok: false, error_code: 401, description: 'Unauthorized' } };
      };

      const bc401 = await ctx.app.inject({
        method: 'POST',
        url: '/v1/broadcasts',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: {
          chatIds: ['2001', '2002', '2003'],
          method: 'sendMessage',
          payload: { text: 'Will hit 401' },
        },
      });
      expect(bc401.statusCode).toBe(201);

      const bcOutcome = await processBroadcast(
        {
          db: ctx.db,
          dispatcher: ctx.dispatcher,
          queue: ctx.queue,
          quota: ctx.quota,
          masterKey: ctx.masterKey,
          logger: ctx.logger,
        },
        bc401.json().id,
      );
      expect(bcOutcome).toBe('failed');

      // Project is now invalid_token -> manual pause/activate bypass without botToken must be rejected (400)
      const bypassPause = await ctx.app.inject({
        method: 'PATCH',
        url: `/api/dashboard/projects/${projectId}`,
        headers: { ...dashHeaders, cookie },
        payload: { status: 'paused' },
      });
      expect(bypassPause.statusCode).toBe(400);

      // Project is now invalid_token -> new jobs rejected with 409 PROJECT_NOT_ACTIVE
      const blockedByInvalidToken = await ctx.app.inject({
        method: 'POST',
        url: '/v1/jobs',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { chatId: '2001', method: 'sendMessage', payload: { text: 'Hi' }, delaySeconds: 0 },
      });
      expect(blockedByInvalidToken.statusCode).toBe(409);
      expect(blockedByInvalidToken.json().error.code).toBe('PROJECT_NOT_ACTIVE');

      // Rotate botToken via PATCH /api/dashboard/projects/:id -> automatically recovers active status!
      const rotate = await ctx.app.inject({
        method: 'PATCH',
        url: `/api/dashboard/projects/${projectId}`,
        headers: { ...dashHeaders, cookie },
        payload: { botToken: TOKEN_A_NEW },
      });
      expect(rotate.statusCode).toBe(200);
      expect(rotate.json().project.status).toBe('active');

      // Unblock chat 4031 via DELETE /v1/blocked-chats/4031
      const unblock = await ctx.app.inject({
        method: 'DELETE',
        url: '/v1/blocked-chats/4031',
        headers: { authorization: `Bearer ${apiKey}` },
      });
      expect(unblock.statusCode).toBe(200);
      const afterUnblock = await ctx.app.inject({
        method: 'GET',
        url: '/v1/blocked-chats',
        headers: { authorization: `Bearer ${apiKey}` },
      });
      expect(afterUnblock.json().items).toHaveLength(0);
    } finally {
      await ctx.app.close();
      await ctx.pglite.close();
    }
  });

  it('enforces per-API-key rate limits on POST /v1/jobs and supports AUTH_MODE=single', async () => {
    const ctx = await setupApp(
      {
        AUTH_MODE: 'single',
        ADMIN_SECRET: 'super-strong-selfhosted-secret-1234',
      },
      2, // tight limit: 2 jobs/min for test
    );
    const dashHeaders = { 'x-requested-with': 'tgcloud-kit' };
    try {
      const login = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/login',
        headers: dashHeaders,
        payload: { secret: 'super-strong-selfhosted-secret-1234' },
      });
      expect(login.statusCode).toBe(200);
      const cookie = extractCookie(login.headers['set-cookie']);

      const proj = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/projects',
        headers: { ...dashHeaders, cookie },
        payload: { name: 'Single Bot', botToken: TOKEN_A },
      });
      const apiKey: string = proj.json().apiKey.rawKey;

      const r1 = await ctx.app.inject({
        method: 'POST',
        url: '/v1/jobs',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { chatId: '1', method: 'sendMessage', payload: { text: '1' }, delaySeconds: 0 },
      });
      const r2 = await ctx.app.inject({
        method: 'POST',
        url: '/v1/jobs',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { chatId: '2', method: 'sendMessage', payload: { text: '2' }, delaySeconds: 0 },
      });
      const r3 = await ctx.app.inject({
        method: 'POST',
        url: '/v1/jobs',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { chatId: '3', method: 'sendMessage', payload: { text: '3' }, delaySeconds: 0 },
      });

      expect(r1.statusCode).toBe(201);
      expect(r2.statusCode).toBe(201);
      expect(r3.statusCode).toBe(429);
      expect(r3.json().error.code).toBe('RATE_LIMITED');
    } finally {
      await ctx.app.close();
      await ctx.pglite.close();
    }
  });

  it('serves built React dashboard from web/dist on / while keeping JSON 404 for unknown /v1/* and /api/* routes', async () => {
    const ctx = await setupApp();
    try {
      const htmlRes = await ctx.app.inject({ method: 'GET', url: '/' });
      expect(htmlRes.statusCode).toBe(200);
      expect(htmlRes.headers['content-type']).toContain('text/html');
      expect(htmlRes.body).toContain('tgcloud-kit');

      const missingApi = await ctx.app.inject({ method: 'GET', url: '/api/unknown' });
      expect(missingApi.statusCode).toBe(404);
      expect(missingApi.json()).toEqual({
        error: { code: 'NOT_FOUND', message: 'Route not found' },
      });
    } finally {
      await ctx.app.close();
      await ctx.pglite.close();
    }
  });

  it('blocks login/register on single-mode synthetic account when running in AUTH_MODE=multi (C2)', async () => {
    const ctx = await setupApp({ AUTH_MODE: 'multi', ALLOW_REGISTRATION: 'true' });
    const dashHeaders = { 'x-requested-with': 'tgcloud-kit' };
    try {
      // Simulate DB initialized previously in AUTH_MODE=single
      await ensureSingleModeUser(ctx.db, 5000);

      const loginPlaceholder = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/login',
        headers: dashHeaders,
        payload: {
          email: SINGLE_MODE_EMAIL,
          password: 'single-mode-disabled-login-placeholder',
        },
      });
      expect(loginPlaceholder.statusCode).toBe(401);

      const registerSingleEmail = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/register',
        headers: dashHeaders,
        payload: {
          email: SINGLE_MODE_EMAIL,
          password: 'StrongPassword123!',
        },
      });
      expect(registerSingleEmail.statusCode).toBe(409);
    } finally {
      await ctx.app.close();
      await ctx.pglite.close();
    }
  });

  it('derives Secure cookie flag from APP_ORIGIN scheme even in NODE_ENV=production (H1) and allows idempotent logout (L4)', async () => {
    const httpProd = await setupApp({
      NODE_ENV: 'production',
      APP_ORIGIN: 'http://203.0.113.10',
      AUTH_MODE: 'single',
      ADMIN_SECRET: 'super-strong-selfhosted-secret-1234',
    });
    const httpsProd = await setupApp({
      NODE_ENV: 'production',
      APP_ORIGIN: 'https://kit.example.com',
      AUTH_MODE: 'single',
      ADMIN_SECRET: 'super-strong-selfhosted-secret-1234',
    });
    const dashHeaders = { 'x-requested-with': 'tgcloud-kit' };

    try {
      const httpLogin = await httpProd.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/login',
        headers: dashHeaders,
        payload: { secret: 'super-strong-selfhosted-secret-1234' },
      });
      expect(httpLogin.statusCode).toBe(200);
      const httpSetCookie = String(httpLogin.headers['set-cookie']);
      expect(httpSetCookie).toContain('HttpOnly');
      expect(httpSetCookie).not.toContain('Secure');

      const httpsLogin = await httpsProd.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/login',
        headers: dashHeaders,
        payload: { secret: 'super-strong-selfhosted-secret-1234' },
      });
      expect(httpsLogin.statusCode).toBe(200);
      const httpsSetCookie = String(httpsLogin.headers['set-cookie']);
      expect(httpsSetCookie).toContain('HttpOnly');
      expect(httpsSetCookie).toContain('Secure');

      // L4: Logout works even with no session cookie or an expired/garbage session cookie
      const logoutNoCookie = await httpProd.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/logout',
        headers: dashHeaders,
      });
      expect(logoutNoCookie.statusCode).toBe(200);
      expect(logoutNoCookie.json()).toEqual({ ok: true });

      const logoutGarbage = await httpProd.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/logout',
        headers: { ...dashHeaders, cookie: 'tgck_session=expired-or-unknown-token' },
      });
      expect(logoutGarbage.statusCode).toBe(200);
      expect(logoutGarbage.json()).toEqual({ ok: true });
    } finally {
      await httpProd.app.close();
      await httpProd.pglite.close();
      await httpsProd.app.close();
      await httpsProd.pglite.close();
    }
  });

  it('reclaims stale processing jobs (>90s) and persists failed_retryable BEFORE scheduling retry (H2)', async () => {
    const ctx = await setupApp();
    const dashHeaders = { 'x-requested-with': 'tgcloud-kit' };
    try {
      const reg = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/register',
        headers: dashHeaders,
        payload: { email: 'h2@example.com', password: 'Password123!' },
      });
      const cookie = extractCookie(reg.headers['set-cookie']);
      const proj = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/projects',
        headers: { ...dashHeaders, cookie },
        payload: { name: 'H2 Bot', botToken: TOKEN_A },
      });
      const apiKey: string = proj.json().apiKey.rawKey;

      // 1) Stale processing reclaim
      const j1 = await ctx.app.inject({
        method: 'POST',
        url: '/v1/jobs',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { chatId: '100', method: 'sendMessage', payload: { text: 'Stale' }, delaySeconds: 0 },
      });
      const jobId1: string = j1.json().id;
      await ctx.db
        .update(scheduledJobs)
        .set({ status: 'processing', updatedAt: new Date(Date.now() - 120_000) })
        .where(eq(scheduledJobs.id, jobId1));

      const reclaimed = await executeScheduledJob(
        {
          db: ctx.db,
          dispatcher: ctx.dispatcher,
          queue: ctx.queue,
          quota: ctx.quota,
          masterKey: ctx.masterKey,
          logger: ctx.logger,
        },
        jobId1,
      );
      expect(reclaimed).toBe('sent');

      // 2) Retry ordering: DB status must ALREADY be failed_retryable when queue.send is called
      tgHandler = (path) => {
        if (path.endsWith('/getMe')) {
          return { status: 200, json: { ok: true, result: { id: 7100000001, is_bot: true, first_name: 'B', username: 'b' } } };
        }
        return { status: 500, json: { ok: false, error_code: 500, description: 'Internal error' } };
      };

      const j2 = await ctx.app.inject({
        method: 'POST',
        url: '/v1/jobs',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { chatId: '101', method: 'sendMessage', payload: { text: 'Retry' }, delaySeconds: 0 },
      });
      const jobId2: string = j2.json().id;

      let statusAtQueueSend: string | null = null;
      const inspectingQueue: QueueScheduler = {
        send: async (q, data, opts) => {
          const [row] = await ctx.db
            .select({ status: scheduledJobs.status })
            .from(scheduledJobs)
            .where(eq(scheduledJobs.id, jobId2));
          statusAtQueueSend = row?.status ?? null;
          return ctx.queue.send(q, data, opts);
        },
        cancel: (q, id) => ctx.queue.cancel(q, id),
        schedule: (q, c, d, o) => ctx.queue.schedule(q, c, d, o),
        unschedule: (q, k) => ctx.queue.unschedule(q, k),
      };

      const retryRes = await executeScheduledJob(
        {
          db: ctx.db,
          dispatcher: ctx.dispatcher,
          queue: inspectingQueue,
          quota: ctx.quota,
          masterKey: ctx.masterKey,
          logger: ctx.logger,
        },
        jobId2,
      );
      expect(retryRes).toBe('retry');
      expect(statusAtQueueSend).toBe('failed_retryable');
    } finally {
      await ctx.app.close();
      await ctx.pglite.close();
    }
  });

  it('paginates /v1/jobs and /v1/broadcasts cleanly with keyset cursors (H3), preserves negative chat IDs in CSV (L2), refunds original month quota (H4), and applies IP rate limit on invalid keys (M2)', async () => {
    const ctx = await setupApp({ FREE_MONTHLY_LIMIT: '100' }, 60, { ipPerMin: 50, broadcastsPerMin: 20 });
    const dashHeaders = { 'x-requested-with': 'tgcloud-kit' };
    try {
      const reg = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/register',
        headers: dashHeaders,
        payload: { email: 'pager@example.com', password: 'Password123!' },
      });
      const userId: string = reg.json().user.id;
      const cookie = extractCookie(reg.headers['set-cookie']);

      const proj = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/projects',
        headers: { ...dashHeaders, cookie },
        payload: { name: 'Pager Bot', botToken: TOKEN_A },
      });
      const projectId: string = proj.json().project.id;
      const apiKey: string = proj.json().apiKey.rawKey;

      // H3: Create 5 jobs and iterate across pages of size 2 without repeats or loops
      const createdJobIds: string[] = [];
      for (let i = 0; i < 5; i += 1) {
        const res = await ctx.app.inject({
          method: 'POST',
          url: '/v1/jobs',
          headers: { authorization: `Bearer ${apiKey}` },
          payload: {
            chatId: String(1000 + i),
            method: 'sendMessage',
            payload: { text: `Job ${i}` },
            delaySeconds: 60,
          },
        });
        expect(res.statusCode).toBe(201);
        createdJobIds.push(res.json().id);
      }

      const pagedJobIds: string[] = [];
      let jobCursor: string | null = null;
      for (let page = 0; page < 5; page += 1) {
        const url = jobCursor ? `/v1/jobs?limit=2&cursor=${jobCursor}` : '/v1/jobs?limit=2';
        const res = await ctx.app.inject({
          method: 'GET',
          url,
          headers: { authorization: `Bearer ${apiKey}` },
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { items: Array<{ id: string }>; nextCursor: string | null };
        pagedJobIds.push(...body.items.map((x) => x.id));
        jobCursor = body.nextCursor;
        if (!jobCursor) break;
      }
      expect(jobCursor).toBeNull();
      expect(pagedJobIds).toHaveLength(5);
      expect(new Set(pagedJobIds)).toEqual(new Set(createdJobIds));

      // Unknown cursor returns empty list cleanly
      const unknownCursorRes = await ctx.app.inject({
        method: 'GET',
        url: '/v1/jobs?limit=2&cursor=00000000-0000-4000-8000-000000000000',
        headers: { authorization: `Bearer ${apiKey}` },
      });
      expect(unknownCursorRes.statusCode).toBe(200);
      expect(unknownCursorRes.json()).toEqual({ items: [], nextCursor: null });

      // H3: Create 3 broadcasts and paginate with limit=2
      const createdBcIds: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const res = await ctx.app.inject({
          method: 'POST',
          url: '/v1/broadcasts',
          headers: { authorization: `Bearer ${apiKey}` },
          payload: {
            chatIds: [String(5000 + i)],
            method: 'sendMessage',
            payload: { text: `BC ${i}` },
          },
        });
        expect(res.statusCode).toBe(201);
        createdBcIds.push(res.json().id);
      }

      const pagedBcIds: string[] = [];
      let bcCursor: string | null = null;
      for (let page = 0; page < 5; page += 1) {
        const url = bcCursor ? `/v1/broadcasts?limit=2&cursor=${bcCursor}` : '/v1/broadcasts?limit=2';
        const res = await ctx.app.inject({
          method: 'GET',
          url,
          headers: { authorization: `Bearer ${apiKey}` },
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { items: Array<{ id: string }>; nextCursor: string | null };
        pagedBcIds.push(...body.items.map((x) => x.id));
        bcCursor = body.nextCursor;
        if (!bcCursor) break;
      }
      expect(bcCursor).toBeNull();
      expect(pagedBcIds).toHaveLength(3);
      expect(new Set(pagedBcIds)).toEqual(new Set(createdBcIds));

      // H4: Cross-month quota refund credits the original month (2025-11), not current month
      const oldMonthDate = new Date('2025-11-15T10:00:00.000Z');
      await ctx.db.insert(monthlyUsage).values({
        userId,
        yearMonth: '2025-11',
        usedCount: 10,
      });
      await ctx.db
        .update(scheduledJobs)
        .set({ createdAt: oldMonthDate })
        .where(eq(scheduledJobs.id, createdJobIds[0]!));
      await ctx.db
        .update(broadcasts)
        .set({ createdAt: oldMonthDate })
        .where(eq(broadcasts.id, createdBcIds[0]!));

      const cancelOldJob = await ctx.app.inject({
        method: 'DELETE',
        url: `/v1/jobs/${createdJobIds[0]}`,
        headers: { authorization: `Bearer ${apiKey}` },
      });
      expect(cancelOldJob.statusCode).toBe(200);

      const cancelOldBc = await ctx.app.inject({
        method: 'POST',
        url: `/v1/broadcasts/${createdBcIds[0]}/cancel`,
        headers: { authorization: `Bearer ${apiKey}` },
      });
      expect(cancelOldBc.statusCode).toBe(200);

      const [novUsage] = await ctx.db
        .select()
        .from(monthlyUsage)
        .where(and(eq(monthlyUsage.userId, userId), eq(monthlyUsage.yearMonth, '2025-11')));
      expect(novUsage?.usedCount).toBe(8); // 10 - 1 (job) - 1 (broadcast)

      // L2: Streaming CSV preserves negative supergroup chat_id (-100...) and neutralizes leading-tab formula
      await ctx.db.insert(blockedChats).values({
        projectId,
        chatId: '-1001234567890',
        reason: '\t=CMD|calc',
        blockedAt: new Date('2026-06-01T00:00:00.000Z'),
      });
      const csv = await ctx.app.inject({
        method: 'GET',
        url: `/api/dashboard/projects/${projectId}/blocked-chats.csv`,
        headers: { cookie },
      });
      expect(csv.statusCode).toBe(200);
      expect(csv.body).toContain("-1001234567890,'\t=CMD|calc,2026-06-01T00:00:00.000Z");
      expect(csv.body).not.toContain("'-1001234567890");
    } finally {
      await ctx.app.close();
      await ctx.pglite.close();
    }
  });

  it('recovers fresh processing jobs on startup without 90s deadlock and keeps valid multi-tenant keys unthrottled by failed-auth IP limiter', async () => {
    const ctx = await setupApp({}, 60, { ipPerMin: 2 });
    const dashHeaders = { 'x-requested-with': 'tgcloud-kit' };
    try {
      const reg = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/auth/register',
        headers: dashHeaders,
        payload: { email: 'nat@example.com', password: 'Password123!' },
      });
      const cookie = extractCookie(reg.headers['set-cookie']);
      const proj = await ctx.app.inject({
        method: 'POST',
        url: '/api/dashboard/projects',
        headers: { ...dashHeaders, cookie },
        payload: { name: 'NAT Bot', botToken: TOKEN_A },
      });
      const apiKey: string = proj.json().apiKey.rawKey;

      // High #1: fresh processing job (5s old) is recovered immediately on startup with expireInSeconds >= 120
      const created = await ctx.app.inject({
        method: 'POST',
        url: '/v1/jobs',
        headers: { authorization: `Bearer ${apiKey}` },
        payload: { chatId: '100', method: 'sendMessage', payload: { text: 'Fresh crash' }, delaySeconds: 0 },
      });
      const jobId: string = created.json().id;
      await ctx.db
        .update(scheduledJobs)
        .set({ status: 'processing', updatedAt: new Date(Date.now() - 5_000) })
        .where(eq(scheduledJobs.id, jobId));

      const recovered = await recoverStuckScheduledJobs(ctx.db, ctx.queue, ctx.logger);
      expect(recovered).toBe(1);
      const lastSent = ctx.queue.sent[ctx.queue.sent.length - 1]!;
      expect(lastSent.options?.expireInSeconds).toBeGreaterThanOrEqual(120);

      // High #3: 5 valid authenticated requests from the same IP are NEVER throttled by ipPerMin: 2
      for (let i = 0; i < 5; i += 1) {
        const ok = await ctx.app.inject({
          method: 'GET',
          url: '/v1/jobs',
          headers: { authorization: `Bearer ${apiKey}` },
        });
        expect(ok.statusCode).toBe(200);
      }

      // Meanwhile, unauthenticated random-Bearer floods ARE capped at ipPerMin: 2
      const r1 = await ctx.app.inject({
        method: 'GET',
        url: '/v1/jobs',
        headers: { authorization: 'Bearer tgck_live_random_1' },
      });
      const r2 = await ctx.app.inject({
        method: 'GET',
        url: '/v1/jobs',
        headers: { authorization: 'Bearer tgck_live_random_2' },
      });
      const r3 = await ctx.app.inject({
        method: 'GET',
        url: '/v1/jobs',
        headers: { authorization: 'Bearer tgck_live_random_3' },
      });
      expect(r1.statusCode).toBe(401);
      expect(r2.statusCode).toBe(401);
      expect(r3.statusCode).toBe(429);
      expect(r3.json().error.code).toBe('RATE_LIMITED');
    } finally {
      await ctx.app.close();
      await ctx.pglite.close();
    }
  });
});
