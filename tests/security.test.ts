import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/logger.js';
import {
  API_KEY_PREFIX,
  generateApiKey,
  hashApiKey,
  verifyHashTimingSafe,
  verifySecretTimingSafe,
} from '../src/security/api-keys.js';
import {
  decryptBotToken,
  encryptBotToken,
  maskBotToken,
  parseMasterKey,
} from '../src/security/crypto.js';
import {
  generateSessionToken,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from '../src/security/passwords.js';
import { sanitizeError, sanitizeText, sanitizeUnknown } from '../src/security/sanitizer.js';
import { validateTelegramPayload } from '../src/api/schemas/telegram.js';

const MASTER_KEY_HEX = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
const OTHER_KEY_HEX = 'f0e1d2c3b4a5968778695a4b3c2d1e0ff0e1d2c3b4a5968778695a4b3c2d1e0f';
const SAMPLE_BOT_TOKEN = '7123456789:AAH_SuperSecret_BotToken_9876543210';

function flipFirstHexByte(hex: string): string {
  const firstByte = Number.parseInt(hex.slice(0, 2), 16);
  const flipped = (firstByte ^ 0xff).toString(16).padStart(2, '0');
  return flipped + hex.slice(2);
}

describe('AES-256-GCM bot token encryption', () => {
  it('encrypts and decrypts bot tokens with unique IVs', () => {
    const masterKey = parseMasterKey(MASTER_KEY_HEX);
    const enc1 = encryptBotToken(SAMPLE_BOT_TOKEN, masterKey);
    const enc2 = encryptBotToken(SAMPLE_BOT_TOKEN, masterKey);

    expect(enc1.iv).not.toBe(enc2.iv);
    expect(enc1.encrypted).not.toBe(enc2.encrypted);
    expect(decryptBotToken(enc1, masterKey)).toBe(SAMPLE_BOT_TOKEN);
    expect(decryptBotToken(enc2, masterKey)).toBe(SAMPLE_BOT_TOKEN);
  });

  it('rejects 1-byte tampering in ciphertext, iv, or auth tag, and wrong master key', () => {
    const masterKey = parseMasterKey(MASTER_KEY_HEX);
    const otherKey = parseMasterKey(OTHER_KEY_HEX);
    const enc = encryptBotToken(SAMPLE_BOT_TOKEN, masterKey);

    expect(() =>
      decryptBotToken({ ...enc, encrypted: flipFirstHexByte(enc.encrypted) }, masterKey),
    ).toThrow();
    expect(() =>
      decryptBotToken({ ...enc, iv: flipFirstHexByte(enc.iv) }, masterKey),
    ).toThrow();
    expect(() =>
      decryptBotToken({ ...enc, tag: flipFirstHexByte(enc.tag) }, masterKey),
    ).toThrow();
    expect(() => decryptBotToken(enc, otherKey)).toThrow();
  });

  it('rejects invalid master key hex strings', () => {
    expect(() => parseMasterKey('short')).toThrow();
    expect(() => parseMasterKey('g'.repeat(64))).toThrow();
  });

  it('masks bot tokens without exposing secret body', () => {
    const masked = maskBotToken(SAMPLE_BOT_TOKEN);
    expect(masked).toBe('712345***:AAH***');
    expect(masked).not.toContain('SuperSecret');
  });
});

describe('API keys & timing-safe comparisons', () => {
  it('generates prefixed API keys, hashes with SHA-256, and verifies safely', () => {
    const generated = generateApiKey();
    expect(generated.rawKey.startsWith(API_KEY_PREFIX)).toBe(true);
    expect(generated.keyPrefix).toBe(generated.rawKey.slice(0, 12));
    expect(generated.keyHash).toBe(hashApiKey(generated.rawKey));

    expect(verifyHashTimingSafe(generated.keyHash, hashApiKey(generated.rawKey))).toBe(true);
    expect(verifyHashTimingSafe(generated.keyHash, hashApiKey('tgck_live_wrong'))).toBe(false);
    expect(verifySecretTimingSafe('my-very-strong-admin-secret', 'my-very-strong-admin-secret')).toBe(
      true,
    );
    expect(verifySecretTimingSafe('my-very-strong-admin-secret', 'short')).toBe(false);
  });
});

describe('Passwords & session tokens', () => {
  it('hashes with scrypt + unique salt and verifies correctly', async () => {
    const h1 = await hashPassword('StrongPass123!');
    const h2 = await hashPassword('StrongPass123!');

    expect(h1).not.toBe(h2);
    expect(await verifyPassword('StrongPass123!', h1)).toBe(true);
    expect(await verifyPassword('WrongPass123!', h1)).toBe(false);
    await expect(hashPassword('short')).rejects.toThrow(/at least 8/);
  });

  it('generates and hashes session tokens', () => {
    const s = generateSessionToken();
    expect(s.rawToken.length).toBeGreaterThanOrEqual(32);
    expect(s.tokenHash).toBe(hashSessionToken(s.rawToken));
  });
});

describe('Log sanitizer & Pino token redaction', () => {
  it('strips Telegram bot tokens and API keys from error messages and URLs', () => {
    const rawMsg = `POST https://api.telegram.org/bot${SAMPLE_BOT_TOKEN}/sendMessage failed with 500; key tgck_live_SecretKey999`;
    const clean = sanitizeText(rawMsg);

    expect(clean).not.toContain(SAMPLE_BOT_TOKEN);
    expect(clean).not.toContain('AAH_SuperSecret');
    expect(clean).not.toContain('SecretKey999');
    expect(clean).toContain('bot[REDACTED]');
    expect(clean).toContain('tgck_live_[REDACTED]');

    const sanitizedErr = sanitizeError(new Error(rawMsg));
    expect(sanitizedErr.message).not.toContain(SAMPLE_BOT_TOKEN);
    expect(sanitizedErr.stack ?? '').not.toContain(SAMPLE_BOT_TOKEN);
  });

  it('never leaks BOT_TOKEN, apiKey, or Authorization headers into real Pino log output', () => {
    const chunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    });

    const logger = createLogger({ level: 'debug', destination: stream });
    const simulatedErr = new Error(
      `Fetch failed for https://api.telegram.org/bot${SAMPLE_BOT_TOKEN}/sendMessage`,
    );

    logger.error(
      {
        err: simulatedErr,
        botToken: SAMPLE_BOT_TOKEN,
        apiKey: 'tgck_live_MySecretApiKey123',
        req: {
          headers: {
            authorization: 'Bearer tgck_live_HeaderSecret456',
            cookie: 'tgck_session=SuperSecretSession',
          },
        },
        nested: {
          url: `https://api.telegram.org/bot${SAMPLE_BOT_TOKEN}/getMe`,
        },
      },
      `Telegram call failed for bot${SAMPLE_BOT_TOKEN}`,
    );

    const output = chunks.join('');
    expect(output.length).toBeGreaterThan(0);
    expect(output).not.toContain(SAMPLE_BOT_TOKEN);
    expect(output).not.toContain('AAH_SuperSecret');
    expect(output).not.toContain('MySecretApiKey123');
    expect(output).not.toContain('HeaderSecret456');
    expect(output).not.toContain('SuperSecretSession');
    expect(output).toContain('[REDACTED]');
  });

  it('preserves Date as ISO string, recursively redacts nested secrets, and scrubs tokens ending in hyphen (L1)', () => {
    const tokenEndingWithHyphen = '7123456789:AAH_SuperSecret_BotToken_987654321-';
    const ts = new Date('2026-12-07T12:00:00.000Z');
    const clean = sanitizeUnknown({
      at: ts,
      message: `Failed calling ${tokenEndingWithHyphen}`,
      deep: {
        nested: {
          password: 'MyPlaintextPassword123',
          api_key: 'tgck_live_secret_value',
          safeField: 'hello',
        },
      },
    }) as {
      at: string;
      message: string;
      deep: { nested: { password: string; api_key: string; safeField: string } };
    };

    expect(clean.at).toBe('2026-12-07T12:00:00.000Z');
    expect(clean.message).not.toContain('AAH_SuperSecret');
    expect(clean.message).toContain('[REDACTED_BOT_TOKEN]');
    expect(clean.deep.nested.password).toBe('[REDACTED]');
    expect(clean.deep.nested.api_key).toBe('[REDACTED]');
    expect(clean.deep.nested.safeField).toBe('hello');
  });
});

describe('SSRF protection on Telegram media URLs (M1)', () => {
  it('blocks trailing-dot localhost, IPv4-mapped IPv6 (dotted & hex), fe80::/10, and unspecified IPv6', () => {
    const blockedUrls = [
      'https://localhost./a.png',
      'https://sub.localhost./a.png',
      'https://[::ffff:127.0.0.1]/a.png',
      'https://[::ffff:7f00:1]/a.png',
      'https://[::ffff:169.254.169.254]/a.png',
      'https://[::ffff:a9fe:a9fe]/a.png',
      'https://[::ffff:10.0.0.1]/a.png',
      'https://[::ffff:a00:1]/a.png',
      'https://[fe90::1]/a.png',
      'https://[febf::1]/a.png',
      'https://[::]/a.png',
      'https://[0:0:0:0:0:0:0:0]/a.png',
    ];

    for (const url of blockedUrls) {
      expect(() => validateTelegramPayload('sendPhoto', { photo: url }), url).toThrow();
    }

    // Legitimate HTTPS media URL and Telegram file_id must still pass
    expect(
      validateTelegramPayload('sendPhoto', { photo: 'https://cdn.example.com/pic.png' }),
    ).toEqual({ photo: 'https://cdn.example.com/pic.png' });
    expect(
      validateTelegramPayload('sendPhoto', { photo: 'AgACAgIAAxkBAAIBQ2abc123' }),
    ).toEqual({ photo: 'AgACAgIAAxkBAAIBQ2abc123' });
  });
});
