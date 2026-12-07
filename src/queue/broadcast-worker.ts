import { and, eq, inArray, lt, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { AppDatabase } from '../db/index.js';
import { blockedChats, broadcastRecipients, broadcasts, projects } from '../db/schema.js';
import { decryptBotToken } from '../security/crypto.js';
import type { TelegramDispatcher } from '../telegram/dispatcher.js';
import type { TelegramMethod } from '../telegram/types.js';
import { abortBroadcastAndRefund, markProjectInvalidToken } from './job-executor.js';
import { QUEUE_BROADCAST_RUN, type QueueScheduler } from './queues.js';
import type { QuotaService } from './quota.js';
import { computeRetryDecision } from './retry-policy.js';

export interface BroadcastWorkerDeps {
  db: AppDatabase;
  dispatcher: TelegramDispatcher;
  queue: QueueScheduler;
  quota: QuotaService;
  masterKey: Buffer;
  logger: Logger;
  batchSize?: number;
  maxBatchesPerRun?: number;
  maxRunDurationMs?: number;
  concurrency?: number;
  isShuttingDown?: () => boolean;
  now?: () => Date;
}

const BROADCAST_EXPIRE_SEC = 300;
const BROADCAST_STALE_PROCESSING_MS = 240_000; // 4 min (< 5 min pg-boss expireInSeconds)

function broadcastSingletonKey(broadcastId: string): string {
  return `broadcast:${broadcastId}`;
}

interface ClaimedRecipientRow {
  id: string;
  chat_id: string;
  attempts: number;
}

interface BroadcastRemainingRow {
  pending_count: number;
  retry_count: number;
  earliest_retry_at: Date | string | null;
  processing_count: number;
}

export async function processBroadcast(
  deps: BroadcastWorkerDeps,
  broadcastId: string,
): Promise<'completed' | 'completed_with_errors' | 'cancelled' | 'failed' | 'rescheduled'> {
  const batchSize = deps.batchSize ?? 50;
  const maxBatchesPerRun = deps.maxBatchesPerRun ?? 4;
  const maxRunDurationMs = deps.maxRunDurationMs ?? 30_000;
  const concurrency = Math.max(1, Math.min(16, deps.concurrency ?? 8));
  const isShuttingDown = deps.isShuttingDown ?? (() => false);
  const getNow = () => (deps.now ? deps.now() : new Date());
  const runStartedAtMs = Date.now();

  const [initialBroadcast] = await deps.db
    .select()
    .from(broadcasts)
    .where(eq(broadcasts.id, broadcastId))
    .limit(1);

  if (!initialBroadcast) {
    return 'failed';
  }
  if (
    initialBroadcast.status === 'cancelled' ||
    initialBroadcast.status === 'completed' ||
    initialBroadcast.status === 'completed_with_errors' ||
    initialBroadcast.status === 'failed'
  ) {
    return initialBroadcast.status;
  }

  if (initialBroadcast.status === 'pending') {
    await deps.db
      .update(broadcasts)
      .set({ status: 'running', startedAt: getNow() })
      .where(and(eq(broadcasts.id, broadcastId), eq(broadcasts.status, 'pending')));
  }

  for (let batchNum = 0; batchNum < maxBatchesPerRun; batchNum++) {
    if (isShuttingDown() || (batchNum > 0 && Date.now() - runStartedAtMs >= maxRunDurationMs)) {
      await deps.queue.send(
        QUEUE_BROADCAST_RUN,
        { broadcastId },
        {
          startAfter: isShuttingDown() ? 5 : 0,
          singletonKey: broadcastSingletonKey(broadcastId),
          expireInSeconds: BROADCAST_EXPIRE_SEC,
        },
      );
      return 'rescheduled';
    }

    const [currentBc] = await deps.db
      .select({ status: broadcasts.status })
      .from(broadcasts)
      .where(eq(broadcasts.id, broadcastId))
      .limit(1);

    if (!currentBc || currentBc.status === 'cancelled') {
      return 'cancelled';
    }
    if (currentBc.status === 'failed') {
      return 'failed';
    }

    // Re-read project & decrypt botToken fresh per batch so rotated tokens take effect immediately
    const [currentProject] = await deps.db
      .select()
      .from(projects)
      .where(eq(projects.id, initialBroadcast.projectId))
      .limit(1);

    if (!currentProject || currentProject.status !== 'active') {
      if (currentProject) {
        await abortBroadcastAndRefund(deps, broadcastId, currentProject.userId, 'failed', getNow());
      } else {
        await deps.db
          .update(broadcasts)
          .set({ status: 'failed', finishedAt: getNow() })
          .where(
            and(eq(broadcasts.id, broadcastId), inArray(broadcasts.status, ['pending', 'running'])),
          );
      }
      return 'failed';
    }

    let botToken: string;
    try {
      botToken = decryptBotToken(
        {
          encrypted: currentProject.botTokenEncrypted,
          iv: currentProject.botTokenIv,
          tag: currentProject.botTokenTag,
        },
        deps.masterKey,
      );
    } catch {
      await abortBroadcastAndRefund(deps, broadcastId, currentProject.userId, 'failed', getNow());
      return 'failed';
    }

    const now = getNow();
    // If bot is currently under a long Telegram 429 freeze (>2s), yield the worker immediately
    // instead of blocking inside sleep() and risking job expiration.
    const pausedUntilMs = deps.dispatcher.getPausedUntilMs(currentProject.id);
    if (pausedUntilMs > now.getTime() + 2_000) {
      const waitSec = Math.max(1, Math.ceil((pausedUntilMs - now.getTime()) / 1_000));
      await deps.queue.send(
        QUEUE_BROADCAST_RUN,
        { broadcastId },
        {
          startAfter: waitSec,
          singletonKey: broadcastSingletonKey(broadcastId),
          expireInSeconds: BROADCAST_EXPIRE_SEC,
        },
      );
      return 'rescheduled';
    }

    // Reclaim stale 'processing' rows inside the worker itself so crashes never deadlock
    const staleProcessingCutoff = new Date(now.getTime() - BROADCAST_STALE_PROCESSING_MS);
    await deps.db
      .update(broadcastRecipients)
      .set({ status: 'pending', updatedAt: now })
      .where(
        and(
          eq(broadcastRecipients.broadcastId, broadcastId),
          eq(broadcastRecipients.status, 'processing'),
          lt(broadcastRecipients.updatedAt, staleProcessingCutoff),
        ),
      );

    const claimedResult = await deps.db.execute(sql`
      WITH next_batch AS (
        SELECT id
        FROM broadcast_recipients
        WHERE broadcast_id = ${broadcastId}
          AND (
            status = 'pending'
            OR (status = 'retry_wait' AND next_retry_at <= ${now})
          )
        ORDER BY id ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE broadcast_recipients br
      SET status = 'processing',
          attempts = br.attempts + 1,
          updated_at = ${now}
      FROM next_batch
      WHERE br.id = next_batch.id
      RETURNING br.id::text AS id, br.chat_id, br.attempts
    `);

    const batch = claimedResult.rows as unknown as ClaimedRecipientRow[];

    if (batch.length === 0) {
      // Single atomic snapshot of remaining recipients avoids TOCTOU between retry_wait and processing
      const remainingRes = await deps.db.execute(sql`
        SELECT
          count(*) FILTER (WHERE status = 'pending')::int AS pending_count,
          count(*) FILTER (WHERE status = 'retry_wait')::int AS retry_count,
          min(next_retry_at) FILTER (WHERE status = 'retry_wait') AS earliest_retry_at,
          count(*) FILTER (WHERE status = 'processing')::int AS processing_count
        FROM broadcast_recipients
        WHERE broadcast_id = ${broadcastId}
      `);

      const rem = (remainingRes.rows[0] as unknown as BroadcastRemainingRow | undefined) ?? {
        pending_count: 0,
        retry_count: 0,
        earliest_retry_at: null,
        processing_count: 0,
      };

      if (rem.pending_count > 0) {
        await deps.queue.send(
          QUEUE_BROADCAST_RUN,
          { broadcastId },
          {
            startAfter: 0,
            singletonKey: broadcastSingletonKey(broadcastId),
            expireInSeconds: BROADCAST_EXPIRE_SEC,
          },
        );
        return 'rescheduled';
      }

      if (rem.retry_count > 0 && rem.earliest_retry_at) {
        const earliestDate = new Date(rem.earliest_retry_at);
        const delaySec = Math.max(
          1,
          Math.ceil((earliestDate.getTime() - getNow().getTime()) / 1000),
        );
        await deps.queue.send(
          QUEUE_BROADCAST_RUN,
          { broadcastId },
          {
            startAfter: delaySec,
            singletonKey: broadcastSingletonKey(broadcastId),
            expireInSeconds: BROADCAST_EXPIRE_SEC,
          },
        );
        return 'rescheduled';
      }

      if (rem.processing_count > 0) {
        // ALWAYS schedule a follow-up check so crashed fresh 'processing' rows can NEVER deadlock
        await deps.queue.send(
          QUEUE_BROADCAST_RUN,
          { broadcastId },
          {
            startAfter: 30,
            singletonKey: broadcastSingletonKey(broadcastId),
            expireInSeconds: BROADCAST_EXPIRE_SEC,
          },
        );
        return 'rescheduled';
      }

      const [finalBc] = await deps.db
        .select({ failedCount: broadcasts.failedCount })
        .from(broadcasts)
        .where(eq(broadcasts.id, broadcastId))
        .limit(1);

      const finalStatus =
        (finalBc?.failedCount ?? 0) > 0 ? 'completed_with_errors' : 'completed';

      await deps.db
        .update(broadcasts)
        .set({ status: finalStatus, finishedAt: getNow() })
        .where(and(eq(broadcasts.id, broadcastId), eq(broadcasts.status, 'running')));

      return finalStatus;
    }

    // Bounded concurrent dispatch pool (up to 8 in-flight calls) + mid-batch cancel/shutdown/429 check
    let nextIdx = 0;
    let stopReason: null | 'cancelled' | 'invalid_token' | 'shutdown' | 'rate_limited' = null;
    let rateLimitResumeAtMs = 0;
    const processedIds = new Set<string>();

    const checkCancelledMidBatch = async (): Promise<boolean> => {
      const [row] = await deps.db
        .select({ status: broadcasts.status })
        .from(broadcasts)
        .where(eq(broadcasts.id, broadcastId))
        .limit(1);
      return !row || row.status === 'cancelled';
    };

    const runSlot = async (): Promise<void> => {
      while (true) {
        if (stopReason !== null) return;
        if (isShuttingDown()) {
          stopReason = 'shutdown';
          return;
        }
        // Yield batch early on long Telegram 429 freeze so worker does not sit sleeping
        const botFreezeUntil = deps.dispatcher.getPausedUntilMs(currentProject.id);
        if (botFreezeUntil > getNow().getTime() + 2_000) {
          rateLimitResumeAtMs = Math.max(rateLimitResumeAtMs, botFreezeUntil);
          stopReason = 'rate_limited';
          return;
        }

        const idx = nextIdx++;
        if (idx >= batch.length) return;

        // Periodically check cancellation mid-batch (every 10 items)
        if (idx > 0 && idx % 10 === 0) {
          if (await checkCancelledMidBatch()) {
            stopReason = 'cancelled';
            return;
          }
        }

        const recipient = batch[idx]!;
        processedIds.add(recipient.id);
        const recipientId = BigInt(recipient.id);

        const outcome = await deps.dispatcher.dispatch({
          projectId: currentProject.id,
          botToken,
          rateLimitPerSec: currentProject.rateLimitPerSec,
          chatId: recipient.chat_id,
          method: initialBroadcast.method as TelegramMethod,
          payload: initialBroadcast.payload,
        });

        const stepNow = getNow();
        const decision = computeRetryDecision(outcome, recipient.attempts);

        if (decision.kind === 'sent') {
          const transitioned = await deps.db
            .update(broadcastRecipients)
            .set({
              status: 'sent',
              telegramMessageId: decision.telegramMessageId,
              errorCode: null,
              errorMessage: null,
              updatedAt: stepNow,
            })
            .where(
              and(
                eq(broadcastRecipients.id, recipientId),
                eq(broadcastRecipients.status, 'processing'),
              ),
            )
            .returning({ id: broadcastRecipients.id });

          if (transitioned.length > 0) {
            await deps.db
              .update(broadcasts)
              .set({ sentCount: sql`${broadcasts.sentCount} + 1` })
              .where(eq(broadcasts.id, broadcastId));
          }

          await deps.db
            .delete(blockedChats)
            .where(
              and(
                eq(blockedChats.projectId, currentProject.id),
                eq(blockedChats.chatId, recipient.chat_id),
              ),
            );
        } else if (decision.kind === 'blocked') {
          const transitioned = await deps.db
            .update(broadcastRecipients)
            .set({
              status: 'blocked',
              errorCode: 403,
              errorMessage: decision.errorMessage,
              updatedAt: stepNow,
            })
            .where(
              and(
                eq(broadcastRecipients.id, recipientId),
                eq(broadcastRecipients.status, 'processing'),
              ),
            )
            .returning({ id: broadcastRecipients.id });

          if (transitioned.length > 0) {
            await deps.db
              .update(broadcasts)
              .set({ blockedCount: sql`${broadcasts.blockedCount} + 1` })
              .where(eq(broadcasts.id, broadcastId));
          }

          await deps.db
            .insert(blockedChats)
            .values({
              projectId: currentProject.id,
              chatId: recipient.chat_id,
              reason: decision.errorMessage,
              blockedAt: stepNow,
            })
            .onConflictDoUpdate({
              target: [blockedChats.projectId, blockedChats.chatId],
              set: { reason: decision.errorMessage, blockedAt: stepNow },
            });
        } else if (decision.kind === 'invalid_token') {
          const transitioned = await deps.db
            .update(broadcastRecipients)
            .set({
              status: 'failed',
              errorCode: 401,
              errorMessage: decision.errorMessage,
              updatedAt: stepNow,
            })
            .where(
              and(
                eq(broadcastRecipients.id, recipientId),
                eq(broadcastRecipients.status, 'processing'),
              ),
            )
            .returning({ id: broadcastRecipients.id });

          if (transitioned.length > 0) {
            await deps.db
              .update(broadcasts)
              .set({ failedCount: sql`${broadcasts.failedCount} + 1` })
              .where(eq(broadcasts.id, broadcastId));
          }

          stopReason = 'invalid_token';
          return;
        } else if (decision.kind === 'retry') {
          const nextRetryAt = new Date(stepNow.getTime() + decision.delaySeconds * 1_000);
          await deps.db
            .update(broadcastRecipients)
            .set({
              status: 'retry_wait',
              nextRetryAt,
              errorCode: decision.errorCode,
              errorMessage: decision.errorMessage,
              updatedAt: stepNow,
            })
            .where(
              and(
                eq(broadcastRecipients.id, recipientId),
                eq(broadcastRecipients.status, 'processing'),
              ),
            );

          if (outcome.kind === 'rate_limited' && decision.delaySeconds > 2) {
            rateLimitResumeAtMs = Math.max(rateLimitResumeAtMs, nextRetryAt.getTime());
            stopReason = 'rate_limited';
            return;
          }
        } else {
          const transitioned = await deps.db
            .update(broadcastRecipients)
            .set({
              status: 'failed',
              errorCode: decision.errorCode,
              errorMessage: decision.errorMessage,
              updatedAt: stepNow,
            })
            .where(
              and(
                eq(broadcastRecipients.id, recipientId),
                eq(broadcastRecipients.status, 'processing'),
              ),
            )
            .returning({ id: broadcastRecipients.id });

          if (transitioned.length > 0) {
            await deps.db
              .update(broadcasts)
              .set({ failedCount: sql`${broadcasts.failedCount} + 1` })
              .where(eq(broadcasts.id, broadcastId));
          }
        }
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, batch.length) }, () => runSlot());
    await Promise.all(workers);

    // Return untouched items in this batch back to 'pending' and restore their attempts counter
    const untouchedIds = batch
      .filter((r) => !processedIds.has(r.id))
      .map((r) => BigInt(r.id));

    if (untouchedIds.length > 0) {
      await deps.db
        .update(broadcastRecipients)
        .set({
          status: 'pending',
          attempts: sql`GREATEST(0, ${broadcastRecipients.attempts} - 1)`,
          updatedAt: getNow(),
        })
        .where(
          and(
            inArray(broadcastRecipients.id, untouchedIds),
            eq(broadcastRecipients.status, 'processing'),
          ),
        );
    }

    if (stopReason === 'invalid_token') {
      await markProjectInvalidToken(deps, currentProject.id, currentProject.userId, getNow());
      return 'failed';
    }
    if (stopReason === 'cancelled') {
      return 'cancelled';
    }
    if (stopReason === 'shutdown') {
      await deps.queue.send(
        QUEUE_BROADCAST_RUN,
        { broadcastId },
        {
          startAfter: 5,
          singletonKey: broadcastSingletonKey(broadcastId),
          expireInSeconds: BROADCAST_EXPIRE_SEC,
        },
      );
      return 'rescheduled';
    }
    if (stopReason === 'rate_limited') {
      const waitSec = Math.max(1, Math.ceil((rateLimitResumeAtMs - getNow().getTime()) / 1_000));
      await deps.queue.send(
        QUEUE_BROADCAST_RUN,
        { broadcastId },
        {
          startAfter: waitSec,
          singletonKey: broadcastSingletonKey(broadcastId),
          expireInSeconds: BROADCAST_EXPIRE_SEC,
        },
      );
      return 'rescheduled';
    }
  }

  // Max batches for this step reached: hand off cleanly to a fresh pg-boss job
  await deps.queue.send(
    QUEUE_BROADCAST_RUN,
    { broadcastId },
    {
      startAfter: 0,
      singletonKey: broadcastSingletonKey(broadcastId),
      expireInSeconds: BROADCAST_EXPIRE_SEC,
    },
  );
  return 'rescheduled';
}

export async function recoverStuckBroadcasts(
  db: AppDatabase,
  queue: QueueScheduler,
  logger: Logger,
  now: Date = new Date(),
): Promise<number> {
  // On fresh container startup (single-instance deployment), reset all 'processing' recipients
  await db
    .update(broadcastRecipients)
    .set({ status: 'pending', updatedAt: now })
    .where(eq(broadcastRecipients.status, 'processing'));

  const active = await db
    .select({ id: broadcasts.id })
    .from(broadcasts)
    .where(inArray(broadcasts.status, ['pending', 'running']));

  for (const bc of active) {
    await queue.send(
      QUEUE_BROADCAST_RUN,
      { broadcastId: bc.id },
      {
        singletonKey: broadcastSingletonKey(bc.id),
        expireInSeconds: BROADCAST_EXPIRE_SEC,
      },
    );
  }

  if (active.length > 0) {
    logger.info({ recoveredBroadcasts: active.length }, 'Recovered active broadcasts after startup');
  }

  return active.length;
}
