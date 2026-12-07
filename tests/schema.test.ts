import { getTableName } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  BROADCAST_METHODS,
  SCHEDULED_JOB_STATUSES,
  TELEGRAM_METHODS,
  schema,
} from '../src/db/schema.js';

describe('Drizzle PostgreSQL schema contract', () => {
  it('defines all 10 tables from SPEC.md with expected SQL names', () => {
    const tableNames = Object.values(schema)
      .map((tbl) => getTableName(tbl))
      .sort();

    expect(tableNames).toEqual([
      'api_keys',
      'blocked_chats',
      'broadcast_recipients',
      'broadcasts',
      'cron_rules',
      'monthly_usage',
      'projects',
      'scheduled_jobs',
      'sessions',
      'users',
    ]);
  });

  it('restricts broadcast methods strictly to the 4 valid broadcast Bot API methods', () => {
    expect(TELEGRAM_METHODS).toHaveLength(6);
    expect(BROADCAST_METHODS).toEqual([
      'sendMessage',
      'sendPhoto',
      'sendDocument',
      'copyMessage',
    ]);
    expect(BROADCAST_METHODS).not.toContain('editMessageText');
    expect(BROADCAST_METHODS).not.toContain('deleteMessage');
  });

  it('matches all 8 scheduled job statuses from STATE_MACHINE.md', () => {
    expect(SCHEDULED_JOB_STATUSES).toEqual([
      'scheduled',
      'queued',
      'processing',
      'sent',
      'failed_retryable',
      'failed_permanent',
      'blocked',
      'cancelled',
    ]);
  });
});
