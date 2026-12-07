import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from 'fastify-type-provider-zod';
import type { Logger } from 'pino';
import type { Env } from '../config/env.js';
import type { AppDatabase } from '../db/index.js';
import type { QueueScheduler } from '../queue/queues.js';
import type { QuotaService } from '../queue/quota.js';
import { sanitizeText } from '../security/sanitizer.js';
import type { TelegramClient } from '../telegram/client.js';
import { AppError } from './errors.js';
import { registerDashboardRoutes } from './routes/dashboard.js';
import { registerV1Routes, type V1RoutesDeps } from './routes/v1.js';

export interface CreateServerOptions {
  env: Env;
  db: AppDatabase;
  dbHealthcheck: () => Promise<boolean>;
  queueHealthcheck: () => Promise<boolean>;
  queue: QueueScheduler;
  quota: QuotaService;
  telegramClient: TelegramClient;
  masterKey: Buffer;
  logger: Logger;
  staticWebDir?: string;
  v1RateLimits?: V1RoutesDeps['rateLimits'];
  authRateLimitMax?: number;
}

export async function createServer(options: CreateServerOptions): Promise<FastifyInstance> {
  const startedAtMs = Date.now();

  const app = Fastify({
    loggerInstance: options.logger as unknown as FastifyBaseLogger,
    bodyLimit: 5 * 1024 * 1024, // 5 MB max per SECURITY_RULES.md
    trustProxy: (_address: string, hop: number) => hop < 1, // Trust strictly 1 reverse proxy hop (Caddy)
  });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  await app.register(cookie);
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: (_req, context) =>
      new AppError(
        429,
        'RATE_LIMITED',
        `Rate limit exceeded. Retry in ${Math.ceil(context.ttl / 1000)}s.`,
        { retryAfterSec: Math.ceil(context.ttl / 1000) },
      ),
  });

  await app.register(swagger, {
    openapi: {
      info: {
        title: 'tgcloud-kit API',
        description:
          'Cron, delayed timers, queues & safe broadcaster for Telegram Serverless (tgcloud.ai) and Bot API',
        version: '0.1.0',
      },
      components: {
        securitySchemes: {
          bearerApiKey: {
            type: 'http',
            scheme: 'bearer',
            description: 'Project API key (tgck_live_...)',
          },
        },
      },
    },
    transform: jsonSchemaTransform,
  });

  await app.register(swaggerUi, {
    routePrefix: '/docs',
  });

  // Unified error handler per API_CONTRACT.md & SECURITY_RULES.md
  app.setErrorHandler((err, _request, reply) => {
    if (err instanceof AppError) {
      return reply.code(err.statusCode).send({
        error: {
          code: err.code,
          message: sanitizeText(err.message),
          ...(err.details ? { details: err.details } : {}),
        },
      });
    }

    if (hasZodFastifySchemaValidationErrors(err)) {
      const first = err.validation[0];
      return reply.code(400).send({
        error: {
          code: 'VALIDATION_ERROR',
          message: sanitizeText(first?.message ?? 'Request validation failed'),
          details: {
            issues: err.validation.map((v) => ({
              path: v.instancePath,
              message: sanitizeText(v.message ?? 'Invalid value'),
            })),
          },
        },
      });
    }

    const statusCode =
      typeof (err as { statusCode?: unknown }).statusCode === 'number'
        ? (err as { statusCode: number }).statusCode
        : 500;

    if (statusCode === 429) {
      return reply.code(429).send({
        error: {
          code: 'RATE_LIMITED',
          message: sanitizeText(err instanceof Error ? err.message : 'Too many requests'),
        },
      });
    }

    if (statusCode >= 400 && statusCode < 500) {
      return reply.code(statusCode).send({
        error: {
          code: 'BAD_REQUEST',
          message: sanitizeText(err instanceof Error ? err.message : 'Bad request'),
        },
      });
    }

    app.log.error({ err }, 'Unhandled internal server error');
    return reply.code(500).send({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
      },
    });
  });

  // Healthcheck (unauthenticated)
  app.get('/health', async (_request, reply) => {
    let dbOk = false;
    let queueOk = false;
    try {
      dbOk = await options.dbHealthcheck();
    } catch {
      dbOk = false;
    }
    try {
      queueOk = await options.queueHealthcheck();
    } catch {
      queueOk = false;
    }

    const healthy = dbOk && queueOk;
    return reply.code(healthy ? 200 : 503).send({
      status: healthy ? 'ok' : 'degraded',
      db: dbOk ? 'ok' : 'error',
      queue: queueOk ? 'ok' : 'error',
      uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
    });
  });

  await app.register(
    async (v1Scope) => {
      await registerV1Routes(v1Scope, {
        db: options.db,
        queue: options.queue,
        quota: options.quota,
        rateLimits: options.v1RateLimits,
      });
    },
    { prefix: '/v1' },
  );

  await app.register(
    async (dashScope) => {
      await registerDashboardRoutes(dashScope, {
        db: options.db,
        env: options.env,
        masterKey: options.masterKey,
        telegramClient: options.telegramClient,
        queue: options.queue,
        quota: options.quota,
        authRateLimitMax: options.authRateLimitMax,
      });
    },
    { prefix: '/api/dashboard' },
  );

  // Serve built React dashboard static assets if present (Layer 5)
  const webDistDir = options.staticWebDir ?? resolve(process.cwd(), 'web', 'dist');
  if (existsSync(webDistDir)) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      wildcard: false,
    });

    app.setNotFoundHandler((request, reply) => {
      if (
        request.url.startsWith('/v1/') ||
        request.url.startsWith('/api/') ||
        request.url.startsWith('/docs')
      ) {
        return reply.code(404).send({
          error: { code: 'NOT_FOUND', message: 'Route not found' },
        });
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}
