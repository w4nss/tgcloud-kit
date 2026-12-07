import { eq } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { AppDatabase } from '../db/index.js';
import { cronRules, projects, scheduledJobs } from '../db/schema.js';
import { SCHEDULED_JOB_EXPIRE_SEC } from './job-executor.js';
import { QUEUE_SCHEDULED_JOB, type QueueScheduler } from './queues.js';
import type { QuotaService } from './quota.js';
import { buildCronSlotIdempotencyKey } from './retry-policy.js';

export interface CronWorkerDeps {
  db: AppDatabase;
  queue: QueueScheduler;
  quota: QuotaService;
  logger: Logger;
  now?: () => Date;
}

export async function handleCronTick(
  deps: CronWorkerDeps,
  cronRuleId: string,
  scheduledSlotTime?: Date,
): Promise<'skipped' | 'deduplicated' | 'quota_exceeded' | 'enqueued'> {
  const now = deps.now ? deps.now() : new Date();
  const slotTime = scheduledSlotTime ?? now;

  const [rule] = await deps.db
    .select()
    .from(cronRules)
    .where(eq(cronRules.id, cronRuleId))
    .limit(1);

  if (!rule || rule.status !== 'active') {
    return 'skipped';
  }

  const [project] = await deps.db
    .select()
    .from(projects)
    .where(eq(projects.id, rule.projectId))
    .limit(1);

  if (!project || project.status !== 'active') {
    return 'skipped';
  }

  const idempotencyKey = buildCronSlotIdempotencyKey(rule.id, slotTime);
  const reservation = await deps.quota.reserve(project.userId, 1, now);

  if (!reservation.allowed) {
    await deps.db
      .insert(scheduledJobs)
      .values({
        projectId: project.id,
        source: 'cron',
        cronRuleId: rule.id,
        idempotencyKey,
        method: rule.method,
        chatId: rule.chatId,
        payload: rule.payload,
        runAt: now,
        status: 'failed_permanent',
        lastErrorCode: 429,
        lastErrorMessage: 'QUOTA_EXCEEDED',
        executedAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoNothing();

    deps.logger.warn(
      { projectId: project.id, cronRuleId: rule.id },
      'Cron tick skipped due to monthly quota limit',
    );
    return 'quota_exceeded';
  }

  const inserted = await deps.db
    .insert(scheduledJobs)
    .values({
      projectId: project.id,
      source: 'cron',
      cronRuleId: rule.id,
      idempotencyKey,
      method: rule.method,
      chatId: rule.chatId,
      payload: rule.payload,
      runAt: now,
      status: 'queued',
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: scheduledJobs.id });

  const jobRow = inserted[0];
  if (!jobRow) {
    await deps.quota.refund(project.userId, 1, now);
    return 'deduplicated';
  }

  let bossJobId: string | null;
  try {
    bossJobId = await deps.queue.send(
      QUEUE_SCHEDULED_JOB,
      { scheduledJobId: jobRow.id },
      { expireInSeconds: SCHEDULED_JOB_EXPIRE_SEC },
    );
  } catch (err) {
    await deps.db
      .update(scheduledJobs)
      .set({
        status: 'failed_permanent',
        lastErrorCode: 500,
        lastErrorMessage: 'Failed to enqueue cron job into pg-boss',
        executedAt: now,
        updatedAt: now,
      })
      .where(eq(scheduledJobs.id, jobRow.id));
    await deps.quota.refund(project.userId, 1, now);
    throw err;
  }

  if (bossJobId) {
    await deps.db
      .update(scheduledJobs)
      .set({ pgbossJobId: bossJobId, updatedAt: now })
      .where(eq(scheduledJobs.id, jobRow.id));
  }

  await deps.db
    .update(cronRules)
    .set({ lastTriggeredAt: now, updatedAt: now })
    .where(eq(cronRules.id, rule.id));

  return 'enqueued';
}
