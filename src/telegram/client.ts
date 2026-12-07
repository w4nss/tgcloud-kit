import { TELEGRAM_METHODS } from '../db/schema.js';
import { sanitizeText } from '../security/sanitizer.js';
import type { TelegramBotInfo, TelegramMethod, TelegramOutcome } from './types.js';

const ALLOWED_METHODS = new Set<string>(TELEGRAM_METHODS);

interface TelegramApiRawResponse {
  ok?: boolean;
  result?: unknown;
  error_code?: number;
  description?: string;
  parameters?: {
    retry_after?: number;
  };
}

export interface TelegramClientOptions {
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export function extractTelegramMessageId(result: unknown): bigint | null {
  if (typeof result === 'object' && result !== null && 'message_id' in result) {
    const rawId = (result as { message_id?: unknown }).message_id;
    if (typeof rawId === 'number' && Number.isInteger(rawId)) {
      return BigInt(rawId);
    }
    if (typeof rawId === 'string' && /^\d+$/.test(rawId)) {
      return BigInt(rawId);
    }
  }
  return null;
}

export class TelegramClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: TelegramClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'https://api.telegram.org').replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
  }

  async getMe(botToken: string): Promise<TelegramBotInfo> {
    const url = `${this.baseUrl}/bot${botToken}/getMe`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'GET',
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      throw new Error(`Telegram getMe network error: ${sanitizeText(String(err))}`);
    }

    const body = await this.safeParseJson(res);
    if (!res.ok || !body?.ok || typeof body.result !== 'object' || body.result === null) {
      const desc = sanitizeText(body?.description ?? `HTTP ${res.status}`);
      throw new Error(`Telegram getMe rejected (${res.status}): ${desc}`);
    }

    const me = body.result as { id?: number | string; username?: string; first_name?: string };
    if (me.id === undefined) {
      throw new Error('Telegram getMe returned malformed bot profile');
    }

    return {
      id: BigInt(me.id),
      username: typeof me.username === 'string' ? me.username : `bot_${me.id}`,
      firstName: typeof me.first_name === 'string' ? me.first_name : 'Telegram Bot',
    };
  }

  async callMethod(
    botToken: string,
    method: TelegramMethod,
    chatId: string,
    payload: Record<string, unknown>,
  ): Promise<TelegramOutcome> {
    if (!ALLOWED_METHODS.has(method)) {
      return {
        kind: 'bad_request',
        errorCode: 400,
        errorMessage: `Disallowed Telegram method: ${sanitizeText(String(method))}`,
      };
    }

    const url = `${this.baseUrl}/bot${botToken}/${method}`;
    const requestBody = {
      ...payload,
      chat_id: chatId,
    };

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const rawMessage = err instanceof Error ? err.message : String(err);
      return {
        kind: 'retryable_error',
        errorCode: null,
        errorMessage: sanitizeText(rawMessage),
      };
    }

    const body = await this.safeParseJson(res);
    const httpStatus = body?.error_code ?? res.status;
    const description = sanitizeText(
      body?.description ?? (res.ok ? 'Unknown response' : `HTTP ${res.status}`),
    );

    if (res.ok && body?.ok === true) {
      return {
        kind: 'sent',
        telegramMessageId: extractTelegramMessageId(body.result),
      };
    }

    if (httpStatus === 429) {
      const rawRetry = body?.parameters?.retry_after;
      const retryAfterSec =
        typeof rawRetry === 'number' && Number.isFinite(rawRetry) && rawRetry > 0 ? rawRetry : 5;
      return {
        kind: 'rate_limited',
        retryAfterSec,
        errorCode: 429,
        errorMessage: description,
      };
    }

    if (httpStatus === 403) {
      return {
        kind: 'blocked',
        errorCode: 403,
        errorMessage: description,
      };
    }

    if (httpStatus === 401) {
      return {
        kind: 'invalid_token',
        errorCode: 401,
        errorMessage: description,
      };
    }

    if (httpStatus >= 400 && httpStatus < 500) {
      return {
        kind: 'bad_request',
        errorCode: httpStatus,
        errorMessage: description,
      };
    }

    return {
      kind: 'retryable_error',
      errorCode: httpStatus >= 500 ? httpStatus : null,
      errorMessage: description,
    };
  }

  private async safeParseJson(res: Response): Promise<TelegramApiRawResponse | null> {
    try {
      const text = await res.text();
      if (!text) return null;
      return JSON.parse(text) as TelegramApiRawResponse;
    } catch {
      return null;
    }
  }
}
