export const QUEUE_SCHEDULED_JOB = 'tgcloud-kit.scheduled-job';
export const QUEUE_CRON_TICK = 'tgcloud-kit.cron-tick';
export const QUEUE_BROADCAST_RUN = 'tgcloud-kit.broadcast-run';
export const QUEUE_RETENTION_CLEANUP = 'tgcloud-kit.retention-cleanup';

export const ALL_QUEUES = [
  QUEUE_SCHEDULED_JOB,
  QUEUE_CRON_TICK,
  QUEUE_BROADCAST_RUN,
  QUEUE_RETENTION_CLEANUP,
] as const;

export interface ScheduledJobPayload {
  scheduledJobId: string;
}

export interface CronTickPayload {
  cronRuleId: string;
}

export interface BroadcastRunPayload {
  broadcastId: string;
}

export interface QueueSendOptions {
  startAfter?: number | Date;
  singletonKey?: string;
  expireInSeconds?: number;
}

export interface QueueScheduleOptions {
  key: string;
  tz?: string;
}

export interface QueueScheduler {
  send(queueName: string, data: object, options?: QueueSendOptions): Promise<string | null>;
  cancel(queueName: string, jobId: string): Promise<void>;
  schedule(
    queueName: string,
    cron: string,
    data: object,
    options: QueueScheduleOptions,
  ): Promise<void>;
  unschedule(queueName: string, key: string): Promise<void>;
}
