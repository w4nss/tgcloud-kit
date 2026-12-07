import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { hashSha256Hex } from './api-keys.js';

const scryptAsync = promisify(scrypt);
const SALT_BYTES = 16;
const KEY_LENGTH = 64;
const HASH_PREFIX = 'scrypt';

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 8) {
    throw new Error('Password must be at least 8 characters long');
  }
  const salt = randomBytes(SALT_BYTES);
  const derived = (await scryptAsync(password, salt, KEY_LENGTH)) as Buffer;
  return `${HASH_PREFIX}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3) {
    return false;
  }
  const [prefix, saltHex, derivedHex] = parts;
  if (prefix !== HASH_PREFIX || !saltHex || !derivedHex) {
    return false;
  }

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(derivedHex, 'hex');
  if (salt.length !== SALT_BYTES || expected.length !== KEY_LENGTH) {
    return false;
  }

  const actual = (await scryptAsync(password, salt, KEY_LENGTH)) as Buffer;
  return timingSafeEqual(expected, actual);
}

export interface GeneratedSessionToken {
  rawToken: string;
  tokenHash: string;
}

export function generateSessionToken(): GeneratedSessionToken {
  const rawToken = randomBytes(32).toString('base64url');
  return {
    rawToken,
    tokenHash: hashSha256Hex(rawToken),
  };
}

export function hashSessionToken(rawToken: string): string {
  return hashSha256Hex(rawToken);
}
