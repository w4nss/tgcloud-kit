import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';

const VALID_MASTER_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function baseEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/tgcloud_kit',
    ENCRYPTION_MASTER_KEY: VALID_MASTER_KEY,
    AUTH_MODE: 'single',
    ADMIN_SECRET: 'super-secret-admin-password',
    ...overrides,
  };
}

describe('parseEnv (fail-fast configuration)', () => {
  it('parses valid AUTH_MODE=single environment with defaults', () => {
    const env = parseEnv(baseEnv());
    expect(env.AUTH_MODE).toBe('single');
    expect(env.PORT).toBe(3000);
    expect(env.FREE_MONTHLY_LIMIT).toBe(5000);
    expect(env.RETENTION_DAYS).toBe(30);
    expect(env.TELEGRAM_API_BASE_URL).toBe('https://api.telegram.org');
    expect(env.ALLOW_REGISTRATION).toBe(true);
  });

  it('rejects AUTH_MODE=single when ADMIN_SECRET is missing or shorter than 16 chars', () => {
    expect(() => parseEnv(baseEnv({ ADMIN_SECRET: undefined }))).toThrow(/ADMIN_SECRET/);
    expect(() => parseEnv(baseEnv({ ADMIN_SECRET: 'too-short-123' }))).toThrow(/ADMIN_SECRET/);
  });

  it('allows AUTH_MODE=multi without ADMIN_SECRET and parses ALLOW_REGISTRATION=false', () => {
    const env = parseEnv(
      baseEnv({
        AUTH_MODE: 'multi',
        ADMIN_SECRET: undefined,
        ALLOW_REGISTRATION: 'false',
        TELEGRAM_API_BASE_URL: 'https://api.telegram.org///',
      }),
    );
    expect(env.AUTH_MODE).toBe('multi');
    expect(env.ALLOW_REGISTRATION).toBe(false);
    expect(env.TELEGRAM_API_BASE_URL).toBe('https://api.telegram.org');
  });

  it('fails fast on invalid ENCRYPTION_MASTER_KEY length or non-hex chars', () => {
    expect(() => parseEnv(baseEnv({ ENCRYPTION_MASTER_KEY: 'abc123' }))).toThrow(
      /ENCRYPTION_MASTER_KEY/,
    );
    expect(() =>
      parseEnv(baseEnv({ ENCRYPTION_MASTER_KEY: 'z'.repeat(64) })),
    ).toThrow(/ENCRYPTION_MASTER_KEY/);
  });

  it('fails fast on non-postgres DATABASE_URL', () => {
    expect(() => parseEnv(baseEnv({ DATABASE_URL: 'mysql://localhost/db' }))).toThrow(
      /DATABASE_URL/,
    );
  });
});
