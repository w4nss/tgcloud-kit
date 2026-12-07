const BOT_URL_TOKEN_REGEX = /bot\d+:[A-Za-z0-9_-]+/g;
const RAW_BOT_TOKEN_REGEX = /(?<![A-Za-z0-9_-])\d{6,15}:[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g;
const API_KEY_REGEX = /tgck_live_[A-Za-z0-9_-]+/g;
const SENSITIVE_KEY_REGEX =
  /^(authorization|cookie|bot_?token|password|password_?hash|secret|admin_?secret|api_?key|raw_?key|token)$/i;

export function sanitizeText(input: string): string {
  return input
    .replace(BOT_URL_TOKEN_REGEX, 'bot[REDACTED]')
    .replace(RAW_BOT_TOKEN_REGEX, '[REDACTED_BOT_TOKEN]')
    .replace(API_KEY_REGEX, 'tgck_live_[REDACTED]');
}

export interface SanitizedError {
  name: string;
  message: string;
  code?: string;
  stack?: string;
}

export function sanitizeError(err: unknown): SanitizedError {
  if (err instanceof Error) {
    const result: SanitizedError = {
      name: sanitizeText(err.name),
      message: sanitizeText(err.message),
    };
    const maybeCode = (err as { code?: unknown }).code;
    if (typeof maybeCode === 'string' || typeof maybeCode === 'number') {
      result.code = sanitizeText(String(maybeCode));
    }
    if (typeof err.stack === 'string') {
      result.stack = sanitizeText(err.stack);
    }
    return result;
  }

  return {
    name: 'UnknownError',
    message: sanitizeText(String(err)),
  };
}

export function sanitizeUnknown(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') {
    return sanitizeText(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value instanceof Error) {
    return sanitizeError(value);
  }
  if (seen.has(value)) {
    return '[Circular]';
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => sanitizeUnknown(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_REGEX.test(k)) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = sanitizeUnknown(v, seen);
    }
  }
  return out;
}
