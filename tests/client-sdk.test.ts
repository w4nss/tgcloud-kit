import { readFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer } from '../src/api/server.js';
import { parseEnv } from '../src/config/env.js';
import type { AppDatabase } from '../src/db/index.js';
import { schema } from '../src/db/schema.js';
import { createLogger } from '../src/logger.js';
import type { QueueScheduler } from '../src/queue/queues.js';
import { QuotaService } from '../src/queue/quota.js';
import { parseMasterKey } from '../src/security/crypto.js';
import { TelegramClient } from '../src/telegram/client.js';

// Emulate Telegram Serverless's `sdk/fetch` module using standard Web fetch
vi.mock('sdk/fetch', () => ({
  fetch: (url: string, init?: RequestInit) => globalThis.fetch(url, init),
}));

const MASTER_KEY_HEX = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const SAMPLE_TOKEN = '7300000003:AAH_ClientSdkTestToken_1122334455';

const noopQueue: QueueScheduler = {
  async send() {
    return 'boss-1';
  },
  async cancel() {},
  async schedule() {},
  async unschedule() {},
};

describe('client/tgcloud-kit.js (zero-npm tgcloud sandbox compliance + live E2E)', () => {
  let tgServer: Server;
  let apiServerUrl: string;
  let apiKey: string;
  let pglite: PGlite;
  let app: Awaited<ReturnType<typeof createServer>>;

  beforeAll(async () => {
    tgServer = createHttpServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          result: { id: 7300000003, is_bot: true, first_name: 'SdkBot', username: 'sdk_bot' },
        }),
      );
    });
    await new Promise<void>((r) => tgServer.listen(0, '127.0.0.1', () => r()));
    const tgBaseUrl = `http://127.0.0.1:${(tgServer.address() as AddressInfo).port}`;

    pglite = new PGlite();
    const migrationSql = readFileSync(
      resolve(process.cwd(), 'drizzle/0000_quick_famine.sql'),
      'utf8',
    );
    for (const stmt of migrationSql
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean)) {
      await pglite.exec(stmt);
    }
    const db = drizzle(pglite, { schema }) as unknown as AppDatabase;

    const env = parseEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      APP_ORIGIN: 'http://127.0.0.1',
      DATABASE_URL: 'postgresql://test:test@localhost:5432/test',
      ENCRYPTION_MASTER_KEY: MASTER_KEY_HEX,
      AUTH_MODE: 'single',
      ADMIN_SECRET: 'super-strong-client-sdk-secret',
      TELEGRAM_API_BASE_URL: tgBaseUrl,
    });

    app = await createServer({
      env,
      db,
      dbHealthcheck: async () => true,
      queueHealthcheck: async () => true,
      queue: noopQueue,
      quota: new QuotaService(db, env.AUTH_MODE),
      telegramClient: new TelegramClient({ baseUrl: tgBaseUrl }),
      masterKey: parseMasterKey(env.ENCRYPTION_MASTER_KEY),
      logger: createLogger({ level: 'silent' }),
    });

    apiServerUrl = await app.listen({ host: '127.0.0.1', port: 0 });

    const login = await app.inject({
      method: 'POST',
      url: '/api/dashboard/auth/login',
      headers: { 'x-requested-with': 'tgcloud-kit' },
      payload: { secret: 'super-strong-client-sdk-secret' },
    });
    const cookie = (login.headers['set-cookie'] as string).split(';')[0]!;

    const proj = await app.inject({
      method: 'POST',
      url: '/api/dashboard/projects',
      headers: { 'x-requested-with': 'tgcloud-kit', cookie },
      payload: { name: 'SDK Test Bot', botToken: SAMPLE_TOKEN },
    });
    apiKey = proj.json().apiKey.rawKey;
  });

  afterAll(async () => {
    await app.close();
    await pglite.close();
    await new Promise<void>((r, rej) => tgServer.close((e) => (e ? rej(e) : r())));
  });

  it('strictly obeys tgcloud V8 runtime rules (zero npm, no node:*, no Buffer/fs/process) and matches demo copy', () => {
    const clientPath = resolve(process.cwd(), 'client/tgcloud-kit.js');
    const demoCopyPath = resolve(
      process.cwd(),
      'examples/tgcloud-demo/tgcloud/lib/tgcloud-kit.js',
    );
    const source = readFileSync(clientPath, 'utf8');
    const demoSource = readFileSync(demoCopyPath, 'utf8');

    expect(demoSource).toBe(source);

    // Must import ONLY from sdk/fetch
    const imports = Array.from(source.matchAll(/^\s*import\s+.*from\s+['"]([^'"]+)['"]/gm)).map(
      (m) => m[1],
    );
    expect(imports).toEqual(['sdk/fetch']);

    // Strip JSDoc / line comments before checking executable code for forbidden Node APIs
    const codeOnly = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');

    // Forbidden Node.js APIs in tgcloud runtime
    expect(codeOnly).not.toMatch(/\brequire\s*\(/);
    expect(codeOnly).not.toMatch(/['"]node:/);
    expect(codeOnly).not.toMatch(/\bBuffer\b/);
    expect(codeOnly).not.toMatch(/\bprocess\./);
    expect(codeOnly).not.toMatch(/\bURLSearchParams\b/);
  });

  it('executes all 14 client methods cleanly over live HTTP against Fastify server', async () => {
    const mod = (await import('../client/tgcloud-kit.js')) as {
      createKit: (opts: { baseUrl: string; apiKey: string }) => Record<string, (...args: any[]) => Promise<any>>;
      TgCloudKitError: new (...args: any[]) => Error & { status: number; code: string };
    };

    const kit = mod.createKit({ baseUrl: apiServerUrl, apiKey });

    // Jobs: schedule -> get -> list -> cancel
    const job = await kit.schedule!({
      chatId: 12345,
      delaySeconds: 120,
      method: 'sendMessage',
      payload: { text: 'Hello from tgcloud!' },
      idempotencyKey: 'sdk-job-1',
    });
    expect(job.status).toBe('scheduled');

    const fetched = await kit.getJob!(job.id);
    expect(fetched.chatId).toBe('12345');

    const listedJobs = await kit.listJobs!({ status: 'scheduled', limit: 10 });
    expect(listedJobs.items.some((j: { id: string }) => j.id === job.id)).toBe(true);

    const cancelled = await kit.cancelJob!(job.id);
    expect(cancelled.status).toBe('cancelled');

    // Crons: upsert -> list -> pause -> delete
    const cron = await kit.upsertCron!('daily_digest', {
      cron: '0 9 * * *',
      timezone: 'Europe/Moscow',
      chatId: '-100123456',
      method: 'sendMessage',
      payload: { text: 'Daily ping' },
    });
    expect(cron.enabled).toBe(true);
    expect(cron.nextRunAt).toBeTruthy();

    const crons = await kit.listCrons!();
    expect(crons.items).toHaveLength(1);

    const paused = await kit.setCronEnabled!('daily_digest', false);
    expect(paused.status).toBe('paused');

    const deletedCron = await kit.deleteCron!('daily_digest');
    expect(deletedCron.status).toBe('deleted');

    // Broadcasts: create -> get -> list -> cancel
    const bc = await kit.broadcast!({
      name: 'SDK Broadcast',
      chatIds: ['101', '102'],
      method: 'sendMessage',
      payload: { text: 'Broadcast msg' },
      idempotencyKey: 'sdk-bc-1',
    });
    expect(bc.totalCount).toBe(2);

    const bcInfo = await kit.getBroadcast!(bc.id);
    expect(bcInfo.id).toBe(bc.id);

    const bcList = await kit.listBroadcasts!({ limit: 5 });
    expect(bcList.items).toHaveLength(1);

    const bcCancelled = await kit.cancelBroadcast!(bc.id);
    expect(bcCancelled.status).toBe('cancelled');

    // Blocked chats: list -> unblock
    const blocked = await kit.getBlockedChats!({ limit: 10 });
    expect(blocked.items).toEqual([]);

    const unblocked = await kit.unblockChat!(12345);
    expect(unblocked).toEqual({ chatId: '12345', unblocked: true });

    // Structured TgCloudKitError on validation error
    await expect(
      kit.broadcast!({
        chatIds: ['101'],
        method: 'deleteMessage',
        payload: { message_id: 1 },
      }),
    ).rejects.toMatchObject({
      name: 'TgCloudKitError',
      status: 400,
      code: 'VALIDATION_ERROR',
    });
  });
});
