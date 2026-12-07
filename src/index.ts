import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureSingleModeUser } from './api/auth.js';
import { createServer } from './api/server.js';
import { loadEnv } from './config/env.js';
import { createDatabase } from './db/index.js';
import { createLogger } from './logger.js';
import { QueueRuntime } from './queue/boss.js';
import { QuotaService } from './queue/quota.js';
import { parseMasterKey } from './security/crypto.js';
import { sanitizeError } from './security/sanitizer.js';
import { TelegramClient } from './telegram/client.js';
import { TelegramDispatcher } from './telegram/dispatcher.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger({ level: env.LOG_LEVEL });
  const masterKey = parseMasterKey(env.ENCRYPTION_MASTER_KEY);

  const dbConn = createDatabase(env.DATABASE_URL);
  if (env.AUTH_MODE === 'single') {
    await ensureSingleModeUser(dbConn.db, env.FREE_MONTHLY_LIMIT);
  }

  const telegramClient = new TelegramClient({ baseUrl: env.TELEGRAM_API_BASE_URL });
  const dispatcher = new TelegramDispatcher({ client: telegramClient });
  const quota = new QuotaService(dbConn.db, env.AUTH_MODE);
  const queueRuntime = new QueueRuntime({
    databaseUrl: env.DATABASE_URL,
    db: dbConn.db,
    dispatcher,
    quota,
    masterKey,
    retentionDays: env.RETENTION_DAYS,
    logger,
  });

  await queueRuntime.start();

  const server = await createServer({
    env,
    db: dbConn.db,
    dbHealthcheck: dbConn.healthcheck,
    queueHealthcheck: () => queueRuntime.healthcheck(),
    queue: queueRuntime,
    quota,
    telegramClient,
    masterKey,
    logger,
  });

  await server.listen({ host: env.HOST, port: env.PORT });
  logger.info(
    {
      authMode: env.AUTH_MODE,
      host: env.HOST,
      port: env.PORT,
      docsUrl: `http://${env.HOST}:${env.PORT}/docs`,
    },
    'tgcloud-kit HTTP server and workers started',
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Gracefully shutting down tgcloud-kit');
    let exitCode = 0;

    try {
      try {
        await server.close();
      } catch (err) {
        exitCode = 1;
        logger.error({ err: sanitizeError(err) }, 'Error closing HTTP server during shutdown');
      }

      try {
        await queueRuntime.stop();
      } catch (err) {
        exitCode = 1;
        logger.error({ err: sanitizeError(err) }, 'Error stopping queue runtime during shutdown');
      }

      try {
        await dbConn.close();
      } catch (err) {
        exitCode = 1;
        logger.error({ err: sanitizeError(err) }, 'Error closing database pool during shutdown');
      }
    } finally {
      process.exit(exitCode);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

function isMainModule(): boolean {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}

if (isMainModule()) {
  main().catch((err: unknown) => {
    console.error('Fatal startup error:', sanitizeError(err));
    process.exit(1);
  });
}

export * from './api/auth.js';
export * from './api/errors.js';
export * from './api/server.js';
export { loadEnv, parseEnv } from './config/env.js';
export { createDatabase } from './db/index.js';
export * as dbSchema from './db/schema.js';
export { createLogger } from './logger.js';
export * from './queue/boss.js';
export * from './queue/broadcast-worker.js';
export * from './queue/cron-worker.js';
export * from './queue/job-executor.js';
export * from './queue/queues.js';
export * from './queue/quota.js';
export * from './queue/retention.js';
export * from './queue/retry-policy.js';
export * from './security/api-keys.js';
export * from './security/crypto.js';
export * from './security/passwords.js';
export * from './security/sanitizer.js';
export * from './telegram/client.js';
export * from './telegram/dispatcher.js';
export * from './telegram/types.js';
