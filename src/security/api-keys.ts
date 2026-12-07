import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const API_KEY_PREFIX = 'tgck_live_';
const KEY_PREFIX_DISPLAY_LENGTH = 12;

export interface GeneratedApiKey {
  rawKey: string;
  keyPrefix: string;
  keyHash: string;
}

export function hashSha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function generateApiKey(): GeneratedApiKey {
  const randomPart = randomBytes(32).toString('base64url');
  const rawKey = `${API_KEY_PREFIX}${randomPart}`;
  return {
    rawKey,
    keyPrefix: rawKey.slice(0, KEY_PREFIX_DISPLAY_LENGTH),
    keyHash: hashSha256Hex(rawKey),
  };
}

export function hashApiKey(rawKey: string): string {
  return hashSha256Hex(rawKey);
}

export function verifyHashTimingSafe(expectedHex: string, actualHex: string): boolean {
  const a = Buffer.from(expectedHex, 'utf8');
  const b = Buffer.from(actualHex, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export function verifySecretTimingSafe(expectedSecret: string, providedSecret: string): boolean {
  const expectedDigest = createHash('sha256').update(expectedSecret, 'utf8').digest();
  const providedDigest = createHash('sha256').update(providedSecret, 'utf8').digest();
  return timingSafeEqual(expectedDigest, providedDigest);
}
