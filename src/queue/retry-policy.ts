import { CronExpressionParser } from 'cron-parser';
import type { TelegramOutcome } from '../telegram/types.js';

export const MAX_RATE_LIMIT_ATTEMPTS = 10;
export const MAX_SERVER_ERROR_ATTEMPTS = 5;
export const SERVER_ERROR_BACKOFF_SECONDS = [5, 15, 45, 120, 300] as const;

export type RetryDecision =
  | {
      kind: 'sent';
      telegramMessageId: bigint | null;
    }
  | {
      kind: 'blocked';
      errorCode: 403;
      errorMessage: string;
    }
  | {
      kind: 'invalid_token';
      errorCode: 401;
      errorMessage: string;
    }
  | {
      kind: 'retry';
      delaySeconds: number;
      errorCode: number | null;
      errorMessage: string;
    }
  | {
      kind: 'failed_permanent';
      errorCode: number | null;
      errorMessage: string;
    };

export function computeRetryDecision(
  outcome: TelegramOutcome,
  attemptNumber: number,
): RetryDecision {
  switch (outcome.kind) {
    case 'sent':
      return {
        kind: 'sent',
        telegramMessageId: outcome.telegramMessageId,
      };
    case 'blocked':
      return {
        kind: 'blocked',
        errorCode: 403,
        errorMessage: outcome.errorMessage,
      };
    case 'invalid_token':
      return {
        kind: 'invalid_token',
        errorCode: 401,
        errorMessage: outcome.errorMessage,
      };
    case 'bad_request':
      return {
        kind: 'failed_permanent',
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
      };
    case 'rate_limited': {
      if (attemptNumber < MAX_RATE_LIMIT_ATTEMPTS) {
        return {
          kind: 'retry',
          delaySeconds: Math.max(1, Math.ceil(outcome.retryAfterSec)),
          errorCode: 429,
          errorMessage: outcome.errorMessage,
        };
      }
      return {
        kind: 'failed_permanent',
        errorCode: 429,
        errorMessage: outcome.errorMessage,
      };
    }
    case 'retryable_error': {
      if (attemptNumber < MAX_SERVER_ERROR_ATTEMPTS) {
        const idx = Math.max(0, Math.min(attemptNumber - 1, SERVER_ERROR_BACKOFF_SECONDS.length - 1));
        return {
          kind: 'retry',
          delaySeconds: SERVER_ERROR_BACKOFF_SECONDS[idx]!,
          errorCode: outcome.errorCode,
          errorMessage: outcome.errorMessage,
        };
      }
      return {
        kind: 'failed_permanent',
        errorCode: outcome.errorCode,
        errorMessage: outcome.errorMessage,
      };
    }
  }
}

export function buildCronSlotIdempotencyKey(cronRuleId: string, at: Date = new Date()): string {
  const year = at.getUTCFullYear();
  const month = String(at.getUTCMonth() + 1).padStart(2, '0');
  const day = String(at.getUTCDate()).padStart(2, '0');
  const hour = String(at.getUTCHours()).padStart(2, '0');
  const minute = String(at.getUTCMinutes()).padStart(2, '0');
  return `cron:${cronRuleId}:${year}-${month}-${day}T${hour}:${minute}Z`;
}

export type CronValidationResult =
  | { valid: true; nextRunAt: Date }
  | { valid: false; error: string };

export function isValidIanaTimezone(timezone: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export function validateCronAndTimezone(
  cronExpression: string,
  timezone = 'UTC',
  fromDate: Date = new Date(),
): CronValidationResult {
  const trimmed = cronExpression.trim();
  const fields = trimmed.split(/\s+/);
  if (fields.length !== 5) {
    return {
      valid: false,
      error: 'Cron expression must have exactly 5 fields (minute hour day month weekday)',
    };
  }
  if (!isValidIanaTimezone(timezone)) {
    return {
      valid: false,
      error: `Invalid IANA timezone: ${timezone}`,
    };
  }

  try {
    const parsed = CronExpressionParser.parse(trimmed, {
      tz: timezone,
      currentDate: fromDate,
    });
    const nextRunAt = parsed.next().toDate();
    return { valid: true, nextRunAt };
  } catch (err) {
    return {
      valid: false,
      error: err instanceof Error ? err.message : 'Invalid cron expression',
    };
  }
}
