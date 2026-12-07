import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL ?? 'postgresql://tgcloud:tgcloud@localhost:5432/tgcloud_kit',
  },
  strict: true,
  verbose: true,
});
