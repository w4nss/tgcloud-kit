import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12;
const AUTH_TAG_LENGTH_BYTES = 16;
const MASTER_KEY_HEX_REGEX = /^[0-9a-fA-F]{64}$/;

export interface EncryptedToken {
  encrypted: string;
  iv: string;
  tag: string;
}

export function parseMasterKey(hexKey: string): Buffer {
  if (!MASTER_KEY_HEX_REGEX.test(hexKey)) {
    throw new Error('ENCRYPTION_MASTER_KEY must be exactly 64 hex characters (32 bytes)');
  }
  const key = Buffer.from(hexKey, 'hex');
  if (key.length !== 32) {
    throw new Error('ENCRYPTION_MASTER_KEY must decode to exactly 32 bytes');
  }
  return key;
}

export function encryptBotToken(plaintext: string, masterKey: Buffer): EncryptedToken {
  if (masterKey.length !== 32) {
    throw new Error('Master key must be 32 bytes');
  }
  if (!plaintext) {
    throw new Error('Cannot encrypt an empty bot token');
  }

  const iv = randomBytes(IV_LENGTH_BYTES);
  const cipher = createCipheriv(ALGORITHM, masterKey, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });

  const encryptedBuf = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    encrypted: encryptedBuf.toString('hex'),
    iv: iv.toString('hex'),
    tag: authTag.toString('hex'),
  };
}

export function decryptBotToken(payload: EncryptedToken, masterKey: Buffer): string {
  if (masterKey.length !== 32) {
    throw new Error('Master key must be 32 bytes');
  }

  const iv = Buffer.from(payload.iv, 'hex');
  const tag = Buffer.from(payload.tag, 'hex');
  const ciphertext = Buffer.from(payload.encrypted, 'hex');

  if (iv.length !== IV_LENGTH_BYTES) {
    throw new Error('Invalid IV length for AES-256-GCM');
  }
  if (tag.length !== AUTH_TAG_LENGTH_BYTES) {
    throw new Error('Invalid authentication tag length for AES-256-GCM');
  }

  const decipher = createDecipheriv(ALGORITHM, masterKey, iv, {
    authTagLength: AUTH_TAG_LENGTH_BYTES,
  });
  decipher.setAuthTag(tag);

  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}

export function maskBotToken(token: string): string {
  const colonIdx = token.indexOf(':');
  if (colonIdx <= 0) {
    return '***';
  }
  const botId = token.slice(0, colonIdx);
  const secret = token.slice(colonIdx + 1);
  const idVisible = botId.slice(0, Math.min(6, botId.length));
  const secretVisible = secret.slice(0, Math.min(3, secret.length));
  return `${idVisible}***:${secretVisible}***`;
}
