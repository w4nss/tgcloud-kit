import { describe, expect, it } from 'vitest';
import {
  MAX_RATE_LIMIT_ATTEMPTS,
  MAX_SERVER_ERROR_ATTEMPTS,
  SERVER_ERROR_BACKOFF_SECONDS,
  buildCronSlotIdempotencyKey,
  computeRetryDecision,
  validateCronAndTimezone,
} from '../src/queue/retry-policy.js';

describe('Retry decision matrix (STATE_MACHINE.md)', () => {
  it('never retries 403 blocked, 401 invalid_token, or 400 bad_request', () => {
    expect(
      computeRetryDecision({ kind: 'blocked', errorCode: 403, errorMessage: 'blocked' }, 1),
    ).toEqual({ kind: 'blocked', errorCode: 403, errorMessage: 'blocked' });

    expect(
      computeRetryDecision({ kind: 'invalid_token', errorCode: 401, errorMessage: 'unauth' }, 1),
    ).toEqual({ kind: 'invalid_token', errorCode: 401, errorMessage: 'unauth' });

    expect(
      computeRetryDecision({ kind: 'bad_request', errorCode: 400, errorMessage: 'bad chat' }, 1),
    ).toEqual({ kind: 'failed_permanent', errorCode: 400, errorMessage: 'bad chat' });
  });

  it('retries 429 using exact retry_after up to MAX_RATE_LIMIT_ATTEMPTS then fails permanently', () => {
    const r1 = computeRetryDecision(
      { kind: 'rate_limited', retryAfterSec: 12, errorCode: 429, errorMessage: '429' },
      1,
    );
    expect(r1).toEqual({ kind: 'retry', delaySeconds: 12, errorCode: 429, errorMessage: '429' });

    const rLast = computeRetryDecision(
      { kind: 'rate_limited', retryAfterSec: 12, errorCode: 429, errorMessage: '429' },
      MAX_RATE_LIMIT_ATTEMPTS,
    );
    expect(rLast).toEqual({ kind: 'failed_permanent', errorCode: 429, errorMessage: '429' });
  });

  it('applies exponential backoff [5, 15, 45, 120, 300] on 5xx / network errors up to 5 attempts', () => {
    for (let attempt = 1; attempt < MAX_SERVER_ERROR_ATTEMPTS; attempt++) {
      const dec = computeRetryDecision(
        { kind: 'retryable_error', errorCode: 502, errorMessage: 'Bad Gateway' },
        attempt,
      );
      expect(dec).toEqual({
        kind: 'retry',
        delaySeconds: SERVER_ERROR_BACKOFF_SECONDS[attempt - 1],
        errorCode: 502,
        errorMessage: 'Bad Gateway',
      });
    }

    const exhausted = computeRetryDecision(
      { kind: 'retryable_error', errorCode: 502, errorMessage: 'Bad Gateway' },
      MAX_SERVER_ERROR_ATTEMPTS,
    );
    expect(exhausted).toEqual({
      kind: 'failed_permanent',
      errorCode: 502,
      errorMessage: 'Bad Gateway',
    });
  });
});

describe('Cron validation & multi-tenant slot idempotency', () => {
  it('validates 5-field cron expressions and IANA timezones', () => {
    const ok = validateCronAndTimezone(
      '0 9 * * 1-5',
      'Europe/Moscow',
      new Date('2026-12-07T00:00:00Z'),
    );
    expect(ok.valid).toBe(true);
    if (ok.valid) {
      // 09:00 Europe/Moscow (UTC+3) = 06:00 UTC
      expect(ok.nextRunAt.toISOString()).toBe('2026-12-07T06:00:00.000Z');
    }

    // Rejects 6-field cron and invalid timezone
    expect(validateCronAndTimezone('* * * * * *', 'UTC').valid).toBe(false);
    expect(validateCronAndTimezone('0 9 * * *', 'Mars/Olympus').valid).toBe(false);
    expect(validateCronAndTimezone('not a cron', 'UTC').valid).toBe(false);
  });

  it('produces deterministic per-UUID slot keys so two projects never collide on identical cron names', () => {
    const slotA1 = buildCronSlotIdempotencyKey('rule-uuid-project-A', new Date('2026-12-08T09:00:12Z'));
    const slotA2 = buildCronSlotIdempotencyKey('rule-uuid-project-A', new Date('2026-12-08T09:00:58Z'));
    const slotB = buildCronSlotIdempotencyKey('rule-uuid-project-B', new Date('2026-12-08T09:00:12Z'));

    expect(slotA1).toBe('cron:rule-uuid-project-A:2026-12-08T09:00Z');
    expect(slotA1).toBe(slotA2); // Same minute -> deduplicated
    expect(slotA1).not.toBe(slotB); // Different project rule UUID -> isolated
  });
});
