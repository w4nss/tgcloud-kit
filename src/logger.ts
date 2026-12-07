import pino, { type DestinationStream, type Logger } from 'pino';
import { sanitizeError, sanitizeText, sanitizeUnknown } from './security/sanitizer.js';

const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'headers.authorization',
  'headers.cookie',
  'authorization',
  'cookie',
  'botToken',
  'bot_token',
  'password',
  'secret',
  'adminSecret',
  'apiKey',
  'api_key',
  'token',
  '*.authorization',
  '*.cookie',
  '*.botToken',
  '*.bot_token',
  '*.password',
  '*.secret',
  '*.apiKey',
  '*.api_key',
  '*.token',
];

export interface CreateLoggerOptions {
  level?: string;
  destination?: DestinationStream;
}

export function createLogger(options: CreateLoggerOptions = {}): Logger {
  const pinoOptions: pino.LoggerOptions = {
    level: options.level ?? 'info',
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    serializers: {
      err: (err: unknown) => sanitizeError(err),
      error: (err: unknown) => sanitizeError(err),
    },
    formatters: {
      log(obj) {
        return sanitizeUnknown(obj) as Record<string, unknown>;
      },
    },
    hooks: {
      logMethod(inputArgs, method) {
        const sanitizedArgs = inputArgs.map((arg) =>
          typeof arg === 'string' ? sanitizeText(arg) : arg,
        ) as Parameters<typeof method>;
        return method.apply(this, sanitizedArgs);
      },
    },
  };

  return options.destination ? pino(pinoOptions, options.destination) : pino(pinoOptions);
}
