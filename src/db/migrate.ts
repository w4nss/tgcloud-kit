import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { loadEnv } from '../config/env.js';
import { createLogger } from '../logger.js';
import { sanitizeError } from '../security/sanitizer.js';
import { createDatabase } from './index.js';

async function main(): Promise<void> {
  const env = loadEnv();
  const logger = createLogger({ level: env.LOG_LEVEL });
  const conn = createDatabase(env.DATABASE_URL, 2);

  try {
    logger.info('Running PostgreSQL migrations from ./drizzle');
    await migrate(conn.db, { migrationsFolder: './drizzle' });
    logger.info('PostgreSQL migrations applied successfully');
  } finally {
    await conn.close();
  }
}

main().catch((err: unknown) => {
  console.error('Migration failed:', sanitizeError(err));
  process.exit(1);
});
