import type { BROADCAST_METHODS, TELEGRAM_METHODS } from '../db/schema.js';

export type TelegramMethod = (typeof TELEGRAM_METHODS)[number];
export type BroadcastMethod = (typeof BROADCAST_METHODS)[number];

export type TelegramOutcome =
  | {
      kind: 'sent';
      telegramMessageId: bigint | null;
    }
  | {
      kind: 'rate_limited';
      retryAfterSec: number;
      errorCode: 429;
      errorMessage: string;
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
      kind: 'bad_request';
      errorCode: number;
      errorMessage: string;
    }
  | {
      kind: 'retryable_error';
      errorCode: number | null;
      errorMessage: string;
    };

export interface TelegramBotInfo {
  id: bigint;
  username: string;
  firstName: string;
}

export interface DispatchRequest {
  projectId: string;
  botToken: string;
  rateLimitPerSec: number;
  chatId: string;
  method: TelegramMethod;
  payload: Record<string, unknown>;
}
