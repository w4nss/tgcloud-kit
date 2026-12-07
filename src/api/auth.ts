import { and, eq, gt, isNull, lt, or } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { AppDatabase } from '../db/index.js';
import { apiKeys, projects, sessions, users } from '../db/schema.js';
import {
  API_KEY_PREFIX,
  hashApiKey,
  verifyHashTimingSafe,
} from '../security/api-keys.js';
import { hashSessionToken } from '../security/passwords.js';
import { forbidden, unauthorized } from './errors.js';

export const SESSION_COOKIE_NAME = 'tgck_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const SINGLE_MODE_EMAIL = 'admin@self-hosted.local';
export const CSRF_HEADER_NAME = 'x-requested-with';
export const CSRF_HEADER_VALUE = 'tgcloud-kit';

export interface ApiKeyContext {
  apiKeyId: string;
  projectId: string;
  userId: string;
  projectStatus: 'active' | 'invalid_token' | 'paused';
  rateLimitPerSec: number;
}

export interface SessionUserContext {
  sessionId: string;
  userId: string;
  email: string;
  monthlyLimit: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    apiKeyContext?: ApiKeyContext;
    sessionUser?: SessionUserContext;
  }
}

export async function ensureSingleModeUser(
  db: AppDatabase,
  monthlyLimit: number,
): Promise<string> {
  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, SINGLE_MODE_EMAIL))
    .limit(1);

  if (existing[0]) {
    return existing[0].id;
  }

  // Unmatchable sentinel — verifyPassword strictly requires 3-part scrypt$<salt>$<hash>
  const disabledPasswordHash = '!disabled-single-mode-account!';
  const inserted = await db
    .insert(users)
    .values({
      email: SINGLE_MODE_EMAIL,
      passwordHash: disabledPasswordHash,
      monthlyLimit,
    })
    .onConflictDoNothing()
    .returning({ id: users.id });

  if (inserted[0]) {
    return inserted[0].id;
  }

  const [fallback] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, SINGLE_MODE_EMAIL))
    .limit(1);

  if (!fallback) {
    throw new Error('Failed to bootstrap single-mode system user');
  }
  return fallback.id;
}

export function extractBearerToken(request: FastifyRequest): string | null {
  const raw = request.headers.authorization;
  if (!raw || typeof raw !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  return match?.[1] ?? null;
}

export function createApiKeyAuthHook(db: AppDatabase) {
  return async function authenticateApiKey(request: FastifyRequest): Promise<void> {
    const rawKey = extractBearerToken(request);
    if (!rawKey || !rawKey.startsWith(API_KEY_PREFIX)) {
      throw unauthorized('Missing or malformed Bearer API key');
    }

    const hashed = hashApiKey(rawKey);
    const rows = await db
      .select({
        apiKeyId: apiKeys.id,
        keyHash: apiKeys.keyHash,
        projectId: projects.id,
        userId: projects.userId,
        projectStatus: projects.status,
        rateLimitPerSec: projects.rateLimitPerSec,
      })
      .from(apiKeys)
      .innerJoin(projects, eq(apiKeys.projectId, projects.id))
      .where(and(eq(apiKeys.keyHash, hashed), isNull(apiKeys.revokedAt)))
      .limit(1);

    const row = rows[0];
    if (!row || !verifyHashTimingSafe(row.keyHash, hashed)) {
      throw unauthorized('Invalid or revoked API key');
    }

    // Throttle lastUsedAt writes (at most once per 60s) to avoid hot row locks on /v1/*
    const now = new Date();
    const staleThreshold = new Date(now.getTime() - 60_000);
    await db
      .update(apiKeys)
      .set({ lastUsedAt: now })
      .where(
        and(
          eq(apiKeys.id, row.apiKeyId),
          or(isNull(apiKeys.lastUsedAt), lt(apiKeys.lastUsedAt, staleThreshold)),
        ),
      );

    request.apiKeyContext = {
      apiKeyId: row.apiKeyId,
      projectId: row.projectId,
      userId: row.userId,
      projectStatus: row.projectStatus,
      rateLimitPerSec: row.rateLimitPerSec,
    };
  };
}

export function createSessionAuthHook(db: AppDatabase) {
  return async function authenticateSession(request: FastifyRequest): Promise<void> {
    const rawToken = request.cookies[SESSION_COOKIE_NAME];
    if (!rawToken) {
      throw unauthorized('Session cookie missing');
    }

    const tokenHash = hashSessionToken(rawToken);
    const now = new Date();
    const rows = await db
      .select({
        sessionId: sessions.id,
        storedTokenHash: sessions.tokenHash,
        userId: users.id,
        email: users.email,
        monthlyLimit: users.monthlyLimit,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, now)))
      .limit(1);

    const row = rows[0];
    if (!row || !verifyHashTimingSafe(row.storedTokenHash, tokenHash)) {
      throw unauthorized('Invalid or expired session');
    }

    request.sessionUser = {
      sessionId: row.sessionId,
      userId: row.userId,
      email: row.email,
      monthlyLimit: row.monthlyLimit,
    };
  };
}

export function createCsrfHook(appOrigin: string) {
  const normalizedAppOrigin = appOrigin.replace(/\/+$/, '').toLowerCase();

  return async function enforceCsrf(request: FastifyRequest): Promise<void> {
    if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') {
      return;
    }

    const headerVal = request.headers[CSRF_HEADER_NAME];
    if (typeof headerVal !== 'string' || headerVal.toLowerCase() !== CSRF_HEADER_VALUE) {
      throw forbidden('Missing required X-Requested-With: tgcloud-kit header', 'CSRF_REQUIRED');
    }

    const originHeader = request.headers.origin;
    if (typeof originHeader === 'string' && originHeader.length > 0) {
      const normalizedOrigin = originHeader.replace(/\/+$/, '').toLowerCase();
      if (normalizedOrigin !== normalizedAppOrigin) {
        throw forbidden('Request Origin does not match APP_ORIGIN', 'CSRF_ORIGIN_MISMATCH');
      }
    }
  };
}

export function setSessionCookie(
  reply: FastifyReply,
  rawToken: string,
  isProduction: boolean,
): void {
  reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction,
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export function clearSessionCookie(reply: FastifyReply, isProduction: boolean): void {
  reply.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: isProduction,
    path: '/',
  });
}
