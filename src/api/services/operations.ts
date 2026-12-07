import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { AppDatabase } from '../../db/index.js';
import {
  broadcastRecipients,
  broadcasts,
  cronRules,
  scheduledJobs,
} from '../../db/schema.js';
import {
  QUEUE_CRON_TICK,
  QUEUE_SCHEDULED_JOB,
  type QueueScheduler,
} from '../../queue/queues.js';
import type { QuotaService } from '../../queue/quota.js';
import { validateCronAndTimezone } from '../../queue/retry-policy.js';
import type { TelegramMethod } from '../../telegram/types.js';
import { conflict, notFound, validationError } from '../errors.js';
import { validateTelegramPayload } from '../schemas/telegram.js';

export interface OperationDeps {
  db: AppDatabase;
  queue: QueueScheduler;
  quota: QuotaService;
}

export async function cancelJobForProject(
  deps: OperationDeps,
  projectId: string,
  userId: string,
  jobId: string,
): Promise<{ id: string; status: 'cancelled' }> {
  const [existing] = await deps.db
    .select()
    .from(scheduledJobs)
    .where(and(eq(scheduledJobs.id, jobId), eq(scheduledJobs.projectId, projectId)))
    .limit(1);

  if (!existing) {
    throw notFound('Scheduled job not found');
  }

  if (existing.status === 'cancelled') {
    return { id: existing.id, status: 'cancelled' };
  }

  if (
    existing.status === 'processing' ||
    existing.status === 'sent' ||
    existing.status === 'blocked' ||
    existing.status === 'failed_permanent'
  ) {
    throw conflict(`Cannot cancel job in status '${existing.status}'`);
  }

  const now = new Date();
  const updated = await deps.db
    .update(scheduledJobs)
    .set({ status: 'cancelled', updatedAt: now })
    .where(
      and(
        eq(scheduledJobs.id, jobId),
        eq(scheduledJobs.projectId, projectId),
        inArray(scheduledJobs.status, ['scheduled', 'queued', 'failed_retryable']),
      ),
    )
    .returning({ id: scheduledJobs.id, pgbossJobId: scheduledJobs.pgbossJobId });

  if (updated.length === 0) {
    throw conflict('Job is already processing or completed');
  }

  if (updated[0]!.pgbossJobId) {
    try {
      await deps.queue.cancel(QUEUE_SCHEDULED_JOB, updated[0]!.pgbossJobId);
    } catch {
      // Safe to ignore if pg-boss already dequeued; atomic DB state blocks execution
    }
  }

  await deps.quota.refund(userId, 1, existing.createdAt);
  return { id: existing.id, status: 'cancelled' };
}

export async function cancelBroadcastForProject(
  deps: OperationDeps,
  projectId: string,
  userId: string,
  broadcastId: string,
): Promise<{ id: string; status: 'cancelled'; refundedQuota: number }> {
  const [existing] = await deps.db
    .select()
    .from(broadcasts)
    .where(and(eq(broadcasts.id, broadcastId), eq(broadcasts.projectId, projectId)))
    .limit(1);

  if (!existing) {
    throw notFound('Broadcast not found');
  }

  if (existing.status === 'cancelled') {
    return { id: existing.id, status: 'cancelled', refundedQuota: 0 };
  }

  if (
    existing.status === 'completed' ||
    existing.status === 'completed_with_errors' ||
    existing.status === 'failed'
  ) {
    throw conflict(`Cannot cancel broadcast in status '${existing.status}'`);
  }

  const now = new Date();
  const updated = await deps.db
    .update(broadcasts)
    .set({
      status: 'cancelled',
      finishedAt: now,
      reservedQuota: 0,
    })
    .where(
      and(
        eq(broadcasts.id, broadcastId),
        eq(broadcasts.projectId, projectId),
        inArray(broadcasts.status, ['pending', 'running']),
      ),
    )
    .returning({ id: broadcasts.id });

  if (updated.length === 0) {
    throw conflict('Broadcast already finished');
  }

  const [unsentRow] = await deps.db
    .select({ count: sql<number>`count(*)::int` })
    .from(broadcastRecipients)
    .where(
      and(
        eq(broadcastRecipients.broadcastId, broadcastId),
        inArray(broadcastRecipients.status, ['pending', 'retry_wait', 'processing']),
      ),
    );

  const refundable = Math.min(existing.reservedQuota, unsentRow?.count ?? 0);
  if (refundable > 0) {
    // Refund against the original reservation month (existing.createdAt)
    await deps.quota.refund(userId, refundable, existing.createdAt);
  }

  return { id: existing.id, status: 'cancelled', refundedQuota: refundable };
}

export interface UpsertCronInput {
  cron: string;
  timezone: string;
  chatId: string;
  method: TelegramMethod;
  payload: Record<string, unknown>;
  enabled: boolean;
}

export async function upsertCronForProject(
  deps: OperationDeps,
  projectId: string,
  name: string,
  input: UpsertCronInput,
) {
  const cronCheck = validateCronAndTimezone(input.cron, input.timezone);
  if (!cronCheck.valid) {
    throw validationError(cronCheck.error);
  }
  const cleanPayload = validateTelegramPayload(input.method, input.payload);
  const now = new Date();
  const nextStatus = input.enabled ? 'active' : 'paused';

  const [existing] = await deps.db
    .select()
    .from(cronRules)
    .where(
      and(
        eq(cronRules.projectId, projectId),
        eq(cronRules.name, name),
        ne(cronRules.status, 'deleted'),
      ),
    )
    .limit(1);

  let rule;
  let created = false;

  if (existing) {
    const [updated] = await deps.db
      .update(cronRules)
      .set({
        cronExpression: input.cron.trim(),
        timezone: input.timezone,
        chatId: input.chatId,
        method: input.method,
        payload: cleanPayload,
        status: nextStatus,
        updatedAt: now,
      })
      .where(eq(cronRules.id, existing.id))
      .returning();
    rule = updated!;
  } else {
    try {
      const [inserted] = await deps.db
        .insert(cronRules)
        .values({
          projectId,
          name,
          cronExpression: input.cron.trim(),
          timezone: input.timezone,
          chatId: input.chatId,
          method: input.method,
          payload: cleanPayload,
          status: nextStatus,
          createdAt: now,
          updatedAt: now,
        })
        .returning();
      rule = inserted!;
      created = true;
    } catch (err) {
      const pgCode =
        (err as { code?: unknown; cause?: { code?: unknown } })?.code ??
        (err as { cause?: { code?: unknown } })?.cause?.code;
      if (pgCode === '23505') {
        const [winner] = await deps.db
          .update(cronRules)
          .set({
            cronExpression: input.cron.trim(),
            timezone: input.timezone,
            chatId: input.chatId,
            method: input.method,
            payload: cleanPayload,
            status: nextStatus,
            updatedAt: now,
          })
          .where(
            and(
              eq(cronRules.projectId, projectId),
              eq(cronRules.name, name),
              ne(cronRules.status, 'deleted'),
            ),
          )
          .returning();
        if (winner) {
          rule = winner;
        } else {
          throw err;
        }
      } else {
        throw err;
      }
    }
  }

  // Strictly keyed by rule.id (UUID) in pg-boss to prevent multi-tenant collisions!
  if (rule.status === 'active') {
    await deps.queue.schedule(
      QUEUE_CRON_TICK,
      rule.cronExpression,
      { cronRuleId: rule.id },
      { key: rule.id, tz: rule.timezone },
    );
  } else {
    await deps.queue.unschedule(QUEUE_CRON_TICK, rule.id);
  }

  return {
    created,
    rule,
    nextRunAt: rule.status === 'active' ? cronCheck.nextRunAt.toISOString() : null,
  };
}

export async function patchCronStatusForProject(
  deps: OperationDeps,
  projectId: string,
  name: string,
  enabled: boolean,
) {
  const [existing] = await deps.db
    .select()
    .from(cronRules)
    .where(
      and(
        eq(cronRules.projectId, projectId),
        eq(cronRules.name, name),
        ne(cronRules.status, 'deleted'),
      ),
    )
    .limit(1);

  if (!existing) {
    throw notFound('Cron rule not found');
  }

  const nextStatus = enabled ? 'active' : 'paused';
  const [updated] = await deps.db
    .update(cronRules)
    .set({ status: nextStatus, updatedAt: new Date() })
    .where(eq(cronRules.id, existing.id))
    .returning();

  const rule = updated!;
  let nextRunAt: string | null = null;

  if (enabled) {
    await deps.queue.schedule(
      QUEUE_CRON_TICK,
      rule.cronExpression,
      { cronRuleId: rule.id },
      { key: rule.id, tz: rule.timezone },
    );
    const check = validateCronAndTimezone(rule.cronExpression, rule.timezone);
    nextRunAt = check.valid ? check.nextRunAt.toISOString() : null;
  } else {
    await deps.queue.unschedule(QUEUE_CRON_TICK, rule.id);
  }

  return { rule, nextRunAt };
}

export async function deleteCronForProject(
  deps: OperationDeps,
  projectId: string,
  name: string,
): Promise<{ id: string; name: string; status: 'deleted' }> {
  const [existing] = await deps.db
    .select()
    .from(cronRules)
    .where(
      and(
        eq(cronRules.projectId, projectId),
        eq(cronRules.name, name),
        ne(cronRules.status, 'deleted'),
      ),
    )
    .limit(1);

  if (!existing) {
    throw notFound('Cron rule not found');
  }

  await deps.db
    .update(cronRules)
    .set({ status: 'deleted', updatedAt: new Date() })
    .where(eq(cronRules.id, existing.id));

  await deps.queue.unschedule(QUEUE_CRON_TICK, existing.id);

  return { id: existing.id, name: existing.name, status: 'deleted' };
}
