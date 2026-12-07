import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { schema } from './schema.js';

export type AppDatabase = NodePgDatabase<typeof schema>;

export interface DatabaseConnection {
  pool: Pool;
  db: AppDatabase;
  close: () => Promise<void>;
  healthcheck: () => Promise<boolean>;
}

export function createDatabase(databaseUrl: string, maxConnections = 10): DatabaseConnection {
  const pool = new Pool({
    connectionString: databaseUrl,
    max: maxConnections,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  const db = drizzle(pool, { schema });

  return {
    pool,
    db,
    async close() {
      await pool.end();
    },
    async healthcheck() {
      const client = await pool.connect();
      try {
        await client.query('SELECT 1');
        return true;
      } finally {
        client.release();
      }
    },
  };
}
