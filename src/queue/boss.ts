import { type JobWithMetadata, PgBoss } from 'pg-boss';
import type { Logger } from 'pino';
import type { AppDatabase } from '../db/index.js';
import type { TelegramDispatcher } from '../telegram/dispatcher.js';
import { processBroadcast, recoverStuckBroadcasts } from './broadcast-worker.js';
import { handleCronTick } from './cron-worker.js';
import { executeScheduledJob, recoverStuckScheduledJobs } from './job-executor.js';
import {
  ALL_QUEUES,
  QUEUE_BROADCAST_RUN,
  QUEUE_CRON_TICK,
  QUEUE_RETENTION_CLEANUP,
  QUEUE_SCHEDULED_JOB,
  type BroadcastRunPayload,
  type CronTickPayload,
  type QueueScheduleOptions,
  type QueueScheduler,
  type QueueSendOptions,
  type ScheduledJobPayload,
} from './queues.js';
import type { QuotaService } from './quota.js';
import { runRetentionCleanup } from './retention.js';

export interface QueueRuntimeOptions {
  databaseUrl: string;
  db: AppDatabase;
  dispatcher: TelegramDispatcher;
  quota: QuotaService;
  masterKey: Buffer;
  retentionDays: number;
  logger: Logger;
}

export class QueueRuntime implements QueueScheduler {
  private readonly boss: PgBoss;
  private started = false;
  private shuttingDown = false;

  constructor(private readonly options: QueueRuntimeOptions) {
    this.boss = new PgBoss({
      connectionString: options.databaseUrl,
      max: 5,
    });

    this.boss.on('error', (err) => {
      options.logger.error({ err }, 'pg-boss runtime error');
    });
  }

  async start(): Promise<void> {
    this.shuttingDown = false;
    await this.boss.start();

    for (const queueName of ALL_QUEUES) {
      if (queueName === QUEUE_BROADCAST_RUN) {
        // 'stately' enforces <=1 active AND <=1 queued job per singletonKey (broadcast:<id>),
        // preventing concurrent workers on the same broadcast while allowing safe continuations.
        await this.boss.createQueue(queueName, { policy: 'stately' });
      } else {
        await this.boss.createQueue(queueName);
      }
    }

    await this.boss.work<ScheduledJobPayload>(
      QUEUE_SCHEDULED_JOB,
      { localConcurrency: 4 },
      async (jobs) => {
        for (const job of jobs) {
          await executeScheduledJob(
            {
              db: this.options.db,
              dispatcher: this.options.dispatcher,
              queue: this,
              quota: this.options.quota,
              masterKey: this.options.masterKey,
              logger: this.options.logger,
            },
            job.data.scheduledJobId,
          );
        }
      },
    );

    await this.boss.work<CronTickPayload>(
      QUEUE_CRON_TICK,
      { localConcurrency: 2, includeMetadata: true },
      async (jobs) => {
        for (const job of jobs) {
          const metaJob = job as Partial<JobWithMetadata<CronTickPayload>> & typeof job;
          const slotDate = metaJob.createdOn instanceof Date ? metaJob.createdOn : new Date();
          await handleCronTick(
            {
              db: this.options.db,
              queue: this,
              quota: this.options.quota,
              logger: this.options.logger,
            },
            job.data.cronRuleId,
            slotDate,
          );
        }
      },
    );

    await this.boss.work<BroadcastRunPayload>(
      QUEUE_BROADCAST_RUN,
      { localConcurrency: 2 },
      async (jobs) => {
        for (const job of jobs) {
          await processBroadcast(
            {
              db: this.options.db,
              dispatcher: this.options.dispatcher,
              queue: this,
              quota: this.options.quota,
              masterKey: this.options.masterKey,
              logger: this.options.logger,
              isShuttingDown: () => this.shuttingDown,
            },
            job.data.broadcastId,
          );
        }
      },
    );

    await this.boss.work(QUEUE_RETENTION_CLEANUP, async () => {
      await runRetentionCleanup(
        this.options.db,
        this.options.retentionDays,
        this.options.logger,
      );
    });

    await this.boss.schedule(
      QUEUE_RETENTION_CLEANUP,
      '0 3 * * *',
      {},
      { key: 'system-daily-retention', tz: 'UTC' },
    );

    await recoverStuckScheduledJobs(this.options.db, this, this.options.logger);
    await recoverStuckBroadcasts(this.options.db, this, this.options.logger);
    this.started = true;
    this.options.logger.info('pg-boss QueueRuntime started with all 4 queues');
  }

  async stop(): Promise<void> {
    if (!this.started) return;
    this.shuttingDown = true;
    await this.boss.stop({ graceful: true, timeout: 10_000 });
    this.started = false;
  }

  async healthcheck(): Promise<boolean> {
    if (!this.started) return false;
    return this.boss.isInstalled();
  }

  async send(queueName: string, data: object, options?: QueueSendOptions): Promise<string | null> {
    return this.boss.send(queueName, data, {
      startAfter: options?.startAfter,
      singletonKey: options?.singletonKey,
      expireInSeconds: options?.expireInSeconds ?? 60,
    });
  }

  async cancel(queueName: string, jobId: string): Promise<void> {
    await this.boss.cancel(queueName, jobId);
  }

  async schedule(
    queueName: string,
    cron: string,
    data: object,
    options: QueueScheduleOptions,
  ): Promise<void> {
    await this.boss.schedule(queueName, cron, data, {
      key: options.key,
      tz: options.tz ?? 'UTC',
    });
  }

  async unschedule(queueName: string, key: string): Promise<void> {
    await this.boss.unschedule(queueName, key);
  }
}
