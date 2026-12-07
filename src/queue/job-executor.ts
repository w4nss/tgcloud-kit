import { and, eq, inArray, lt, or, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { AppDatabase } from '../db/index.js';
import {
  blockedChats,
  broadcastRecipients,
  broadcasts,
  projects,
  scheduledJobs,
} from '../db/schema.js';
import { decryptBotToken } from '../security/crypto.js';
import { sanitizeError } from '../security/sanitizer.js';
import type { TelegramDispatcher } from '../telegram/dispatcher.js';
import type { TelegramMethod } from '../telegram/types.js';
import { QUEUE_SCHEDULED_JOB, type QueueScheduler } from './queues.js';
import type { QuotaService } from './quota.js';
import { computeRetryDecision } from './retry-policy.js';

export interface JobExecutorDeps {
  db: AppDatabase;
  dispatcher: TelegramDispatcher;
  queue: QueueScheduler;
  quota: QuotaService;
  masterKey: Buffer;
  logger: Logger;
  now?: () => Date;
}

export async function abortBroadcastAndRefund(
  deps: Pick<JobExecutorDeps, 'db' | 'quota'>,
  broadcastId: string,
  userId: string,
  terminalStatus: 'cancelled' | 'failed',
  now: Date,
): Promise<number> {
  const [existing] = await deps.db
    .select({
      id: broadcasts.id,
      reservedQuota: broadcasts.reservedQuota,
      createdAt: broadcasts.createdAt,
    })
    .from(broadcasts)
    .where(and(eq(broadcasts.id, broadcastId), inArray(broadcasts.status, ['pending', 'running'])))
    .limit(1);

  if (!existing) {
    return 0;
  }

  const updated = await deps.db
    .update(broadcasts)
    .set({ status: terminalStatus, finishedAt: now, reservedQuota: 0 })
    .where(and(eq(broadcasts.id, broadcastId), inArray(broadcasts.status, ['pending', 'running'])))
    .returning({ id: broadcasts.id });

  if (updated.length === 0) {
    return 0;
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
    // Refund against the original reservation month (createdAt) to prevent cross-month quota bypass
    await deps.quota.refund(userId, refundable, existing.createdAt);
  }
  return refundable;
}

export async function markProjectInvalidToken(
  deps: Pick<JobExecutorDeps, 'db' | 'quota' | 'logger'>,
  projectId: string,
  userId: string,
  now: Date,
): Promise<void> {
  await deps.db
    .update(projects)
    .set({ status: 'invalid_token', updatedAt: now })
    .where(eq(projects.id, projectId));

  const activeBroadcasts = await deps.db
    .select({ id: broadcasts.id })
    .from(broadcasts)
    .where(
      and(eq(broadcasts.projectId, projectId), inArray(broadcasts.status, ['pending', 'running'])),
    );

  for (const bc of activeBroadcasts) {
    await abortBroadcastAndRefund(deps, bc.id, userId, 'failed', now);
  }

  deps.logger.warn({ projectId }, 'Project marked invalid_token after Telegram HTTP 401');
}

export const SCHEDULED_JOB_EXPIRE_SEC = 120;
const STALE_SCHEDULED_JOB_MS = 90 * 1000;

export async function recoverStuckScheduledJobs(
  db: AppDatabase,
  queue: QueueScheduler,
  logger: Logger,
  now: Date = new Date(),
): Promise<number> {
  // Single-instance deployment: on fresh startup, no prior worker can still be alive,
  // so reset ALL 'processing' rows immediately instead of waiting past stale cutoff.
  const recovered = await db
    .update(scheduledJobs)
    .set({ status: 'queued', updatedAt: now })
    .where(eq(scheduledJobs.status, 'processing'))
    .returning({ id: scheduledJobs.id });

  for (const row of recovered) {
    const bossJobId = await queue.send(
      QUEUE_SCHEDULED_JOB,
      { scheduledJobId: row.id },
      { expireInSeconds: SCHEDULED_JOB_EXPIRE_SEC },
    );
    if (bossJobId) {
      await db
        .update(scheduledJobs)
        .set({ pgbossJobId: bossJobId })
        .where(eq(scheduledJobs.id, row.id));
    }
  }

  if (recovered.length > 0) {
    logger.info({ recoveredJobs: recovered.length }, 'Recovered stuck scheduled_jobs after startup');
  }
  return recovered.length;
}

export async function executeScheduledJob(
  deps: JobExecutorDeps,
  scheduledJobId: string,
): Promise<'skipped' | 'sent' | 'blocked' | 'retry' | 'failed_permanent'> {
  const now = deps.now ? deps.now() : new Date();
  const staleProcessingCutoff = new Date(now.getTime() - STALE_SCHEDULED_JOB_MS);

  // Atomic state claim prevents race with DELETE /v1/jobs/:id AND allows reclaiming crashed processing jobs
  const claimedRows = await deps.db
    .update(scheduledJobs)
    .set({
      status: 'processing',
      attempts: sql`${scheduledJobs.attempts} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(scheduledJobs.id, scheduledJobId),
        or(
          inArray(scheduledJobs.status, ['scheduled', 'queued', 'failed_retryable']),
          and(
            eq(scheduledJobs.status, 'processing'),
            lt(scheduledJobs.updatedAt, staleProcessingCutoff),
          ),
        ),
      ),
    )
    .returning();

  const job = claimedRows[0];
  if (!job) {
    return 'skipped';
  }

  const [project] = await deps.db
    .select()
    .from(projects)
    .where(eq(projects.id, job.projectId))
    .limit(1);

  if (!project || project.status !== 'active') {
    await deps.db
      .update(scheduledJobs)
      .set({
        status: 'failed_permanent',
        lastErrorCode: 409,
        lastErrorMessage: project ? `Project is ${project.status}` : 'Project not found',
        executedAt: now,
        updatedAt: now,
      })
      .where(eq(scheduledJobs.id, job.id));
    return 'failed_permanent';
  }

  let botToken: string;
  try {
    botToken = decryptBotToken(
      {
        encrypted: project.botTokenEncrypted,
        iv: project.botTokenIv,
        tag: project.botTokenTag,
      },
      deps.masterKey,
    );
  } catch (err) {
    const safeErr = sanitizeError(err);
    await deps.db
      .update(scheduledJobs)
      .set({
        status: 'failed_permanent',
        lastErrorCode: 500,
        lastErrorMessage: `Token decryption failed: ${safeErr.message}`,
        executedAt: now,
        updatedAt: now,
      })
      .where(eq(scheduledJobs.id, job.id));
    deps.logger.error({ projectId: project.id, jobId: job.id }, 'Failed to decrypt bot token');
    return 'failed_permanent';
  }

  const outcome = await deps.dispatcher.dispatch({
    projectId: project.id,
    botToken,
    rateLimitPerSec: project.rateLimitPerSec,
    chatId: job.chatId,
    method: job.method as TelegramMethod,
    payload: job.payload,
  });

  const finishedAt = deps.now ? deps.now() : new Date();
  const decision = computeRetryDecision(outcome, job.attempts);

  switch (decision.kind) {
    case 'sent': {
      await deps.db
        .update(scheduledJobs)
        .set({
          status: 'sent',
          telegramMessageId: decision.telegramMessageId,
          lastErrorCode: null,
          lastErrorMessage: null,
          executedAt: finishedAt,
          updatedAt: finishedAt,
        })
        .where(eq(scheduledJobs.id, job.id));

      await deps.db
        .delete(blockedChats)
        .where(and(eq(blockedChats.projectId, project.id), eq(blockedChats.chatId, job.chatId)));

      return 'sent';
    }

    case 'blocked': {
      await deps.db
        .update(scheduledJobs)
        .set({
          status: 'blocked',
          lastErrorCode: 403,
          lastErrorMessage: decision.errorMessage,
          executedAt: finishedAt,
          updatedAt: finishedAt,
        })
        .where(eq(scheduledJobs.id, job.id));

      await deps.db
        .insert(blockedChats)
        .values({
          projectId: project.id,
          chatId: job.chatId,
          reason: decision.errorMessage,
          blockedAt: finishedAt,
        })
        .onConflictDoUpdate({
          target: [blockedChats.projectId, blockedChats.chatId],
          set: {
            reason: decision.errorMessage,
            blockedAt: finishedAt,
          },
        });

      return 'blocked';
    }

    case 'invalid_token': {
      await deps.db
        .update(scheduledJobs)
        .set({
          status: 'failed_permanent',
          lastErrorCode: 401,
          lastErrorMessage: decision.errorMessage,
          executedAt: finishedAt,
          updatedAt: finishedAt,
        })
        .where(eq(scheduledJobs.id, job.id));

      await markProjectInvalidToken(deps, project.id, project.userId, finishedAt);
      return 'failed_permanent';
    }

    case 'retry': {
      // CRITICAL: Update DB status to failed_retryable BEFORE enqueuing retry to avoid race with fast workers
      await deps.db
        .update(scheduledJobs)
        .set({
          status: 'failed_retryable',
          lastErrorCode: decision.errorCode,
          lastErrorMessage: decision.errorMessage,
          updatedAt: finishedAt,
        })
        .where(eq(scheduledJobs.id, job.id));

      const nextBossJobId = await deps.queue.send(
        QUEUE_SCHEDULED_JOB,
        { scheduledJobId: job.id },
        {
          startAfter: decision.delaySeconds,
          expireInSeconds: SCHEDULED_JOB_EXPIRE_SEC,
        },
      );

      if (nextBossJobId) {
        await deps.db
          .update(scheduledJobs)
          .set({ pgbossJobId: nextBossJobId })
          .where(eq(scheduledJobs.id, job.id));
      }

      return 'retry';
    }

    case 'failed_permanent': {
      await deps.db
        .update(scheduledJobs)
        .set({
          status: 'failed_permanent',
          lastErrorCode: decision.errorCode,
          lastErrorMessage: decision.errorMessage,
          executedAt: finishedAt,
          updatedAt: finishedAt,
        })
        .where(eq(scheduledJobs.id, job.id));

      return 'failed_permanent';
    }
  }
}
