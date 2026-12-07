import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const TELEGRAM_METHODS = [
  'sendMessage',
  'sendPhoto',
  'sendDocument',
  'copyMessage',
  'editMessageText',
  'deleteMessage',
] as const;

export const BROADCAST_METHODS = [
  'sendMessage',
  'sendPhoto',
  'sendDocument',
  'copyMessage',
] as const;

export const PROJECT_STATUSES = ['active', 'invalid_token', 'paused'] as const;

export const JOB_SOURCES = ['timer', 'cron'] as const;

export const SCHEDULED_JOB_STATUSES = [
  'scheduled',
  'queued',
  'processing',
  'sent',
  'failed_retryable',
  'failed_permanent',
  'blocked',
  'cancelled',
] as const;

export const CRON_RULE_STATUSES = ['active', 'paused', 'deleted'] as const;

export const BROADCAST_STATUSES = [
  'pending',
  'running',
  'completed',
  'completed_with_errors',
  'cancelled',
  'failed',
] as const;

export const BROADCAST_RECIPIENT_STATUSES = [
  'pending',
  'processing',
  'sent',
  'retry_wait',
  'blocked',
  'failed',
] as const;

export const telegramMethodEnum = pgEnum('telegram_method', TELEGRAM_METHODS);
export const broadcastMethodEnum = pgEnum('broadcast_method', BROADCAST_METHODS);
export const projectStatusEnum = pgEnum('project_status', PROJECT_STATUSES);
export const jobSourceEnum = pgEnum('job_source', JOB_SOURCES);
export const scheduledJobStatusEnum = pgEnum('scheduled_job_status', SCHEDULED_JOB_STATUSES);
export const cronRuleStatusEnum = pgEnum('cron_rule_status', CRON_RULE_STATUSES);
export const broadcastStatusEnum = pgEnum('broadcast_status', BROADCAST_STATUSES);
export const broadcastRecipientStatusEnum = pgEnum(
  'broadcast_recipient_status',
  BROADCAST_RECIPIENT_STATUSES,
);

// 1. users
export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  monthlyLimit: integer('monthly_limit').notNull().default(5000),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// 2. sessions
export const sessions = pgTable(
  'sessions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('sessions_user_id_idx').on(table.userId),
    index('sessions_expires_at_idx').on(table.expiresAt),
  ],
);

// 3. monthly_usage
export const monthlyUsage = pgTable(
  'monthly_usage',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    yearMonth: text('year_month').notNull(),
    usedCount: integer('used_count').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.yearMonth] })],
);

// 4. projects
export const projects = pgTable(
  'projects',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    telegramBotId: bigint('telegram_bot_id', { mode: 'bigint' }).notNull(),
    botUsername: text('bot_username').notNull(),
    botTokenEncrypted: text('bot_token_encrypted').notNull(),
    botTokenIv: text('bot_token_iv').notNull(),
    botTokenTag: text('bot_token_tag').notNull(),
    botTokenMasked: text('bot_token_masked').notNull(),
    status: projectStatusEnum('status').notNull().default('active'),
    rateLimitPerSec: integer('rate_limit_per_sec').notNull().default(25),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('projects_user_id_idx').on(table.userId)],
);

// 5. api_keys
export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    keyPrefix: text('key_prefix').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('api_keys_project_id_idx').on(table.projectId)],
);

// 6. cron_rules
export const cronRules = pgTable(
  'cron_rules',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    cronExpression: text('cron_expression').notNull(),
    timezone: text('timezone').notNull().default('UTC'),
    method: telegramMethodEnum('method').notNull(),
    chatId: text('chat_id').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: cronRuleStatusEnum('status').notNull().default('active'),
    lastTriggeredAt: timestamp('last_triggered_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('cron_rules_project_name_active_uidx')
      .on(table.projectId, table.name)
      .where(sql`${table.status} != 'deleted'`),
    index('cron_rules_project_status_idx').on(table.projectId, table.status),
  ],
);

// 7. scheduled_jobs
export const scheduledJobs = pgTable(
  'scheduled_jobs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    pgbossJobId: text('pgboss_job_id'),
    source: jobSourceEnum('source').notNull().default('timer'),
    cronRuleId: uuid('cron_rule_id').references(() => cronRules.id, { onDelete: 'set null' }),
    idempotencyKey: text('idempotency_key'),
    method: telegramMethodEnum('method').notNull(),
    chatId: text('chat_id').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    runAt: timestamp('run_at', { withTimezone: true }).notNull(),
    status: scheduledJobStatusEnum('status').notNull().default('scheduled'),
    attempts: integer('attempts').notNull().default(0),
    lastErrorCode: integer('last_error_code'),
    lastErrorMessage: text('last_error_message'),
    telegramMessageId: bigint('telegram_message_id', { mode: 'bigint' }),
    executedAt: timestamp('executed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('scheduled_jobs_project_idempotency_uidx')
      .on(table.projectId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index('scheduled_jobs_project_status_run_idx').on(table.projectId, table.status, table.runAt),
    index('scheduled_jobs_created_at_idx').on(table.createdAt),
  ],
);

// 8. broadcasts
export const broadcasts = pgTable(
  'broadcasts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    idempotencyKey: text('idempotency_key'),
    name: text('name'),
    method: broadcastMethodEnum('method').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: broadcastStatusEnum('status').notNull().default('pending'),
    totalCount: integer('total_count').notNull().default(0),
    skippedBlockedCount: integer('skipped_blocked_count').notNull().default(0),
    sentCount: integer('sent_count').notNull().default(0),
    blockedCount: integer('blocked_count').notNull().default(0),
    failedCount: integer('failed_count').notNull().default(0),
    reservedQuota: integer('reserved_quota').notNull().default(0),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('broadcasts_project_idempotency_uidx')
      .on(table.projectId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index('broadcasts_project_status_created_idx').on(
      table.projectId,
      table.status,
      table.createdAt,
    ),
  ],
);

// 9. broadcast_recipients
export const broadcastRecipients = pgTable(
  'broadcast_recipients',
  {
    id: bigserial('id', { mode: 'bigint' }).primaryKey(),
    broadcastId: uuid('broadcast_id')
      .notNull()
      .references(() => broadcasts.id, { onDelete: 'cascade' }),
    chatId: text('chat_id').notNull(),
    status: broadcastRecipientStatusEnum('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    errorCode: integer('error_code'),
    errorMessage: text('error_message'),
    telegramMessageId: bigint('telegram_message_id', { mode: 'bigint' }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('broadcast_recipients_broadcast_chat_uidx').on(table.broadcastId, table.chatId),
    index('broadcast_recipients_poll_idx').on(table.broadcastId, table.status, table.nextRetryAt),
  ],
);

// 10. blocked_chats
export const blockedChats = pgTable(
  'blocked_chats',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    chatId: text('chat_id').notNull(),
    reason: text('reason').notNull(),
    blockedAt: timestamp('blocked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.projectId, table.chatId] }),
    index('blocked_chats_project_blocked_at_idx').on(table.projectId, table.blockedAt),
  ],
);

export const schema = {
  users,
  sessions,
  monthlyUsage,
  projects,
  apiKeys,
  cronRules,
  scheduledJobs,
  broadcasts,
  broadcastRecipients,
  blockedChats,
};
