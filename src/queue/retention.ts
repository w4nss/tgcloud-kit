import { and, inArray, lt, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import type { AppDatabase } from '../db/index.js';
import { broadcastRecipients, broadcasts, scheduledJobs, sessions } from '../db/schema.js';

export interface RetentionResult {
  deletedRecipients: number;
  deletedJobs: number;
  deletedSessions: number;
}

export async function runRetentionCleanup(
  db: AppDatabase,
  retentionDays: number,
  logger: Logger,
  now: Date = new Date(),
): Promise<RetentionResult> {
  const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);

  const deletedRecipientsResult = await db.execute(sql`
    DELETE FROM broadcast_recipients br
    USING broadcasts b
    WHERE br.broadcast_id = b.id
      AND b.status IN ('completed', 'completed_with_errors', 'cancelled', 'failed')
      AND COALESCE(b.finished_at, b.created_at) < ${cutoff}
  `);

  const deletedJobsRows = await db
    .delete(scheduledJobs)
    .where(
      and(
        inArray(scheduledJobs.status, ['sent', 'blocked', 'failed_permanent', 'cancelled']),
        lt(scheduledJobs.updatedAt, cutoff),
      ),
    )
    .returning({ id: scheduledJobs.id });

  const deletedSessionsRows = await db
    .delete(sessions)
    .where(lt(sessions.expiresAt, now))
    .returning({ id: sessions.id });

  const result: RetentionResult = {
    deletedRecipients: deletedRecipientsResult.rowCount ?? 0,
    deletedJobs: deletedJobsRows.length,
    deletedSessions: deletedSessionsRows.length,
  };

  logger.info({ retentionDays, ...result }, 'Retention cleanup completed');
  return result;
}
