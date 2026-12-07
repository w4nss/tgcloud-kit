import { isIP } from 'node:net';
import { z } from 'zod';
import { BROADCAST_METHODS, TELEGRAM_METHODS } from '../../db/schema.js';
import type { BroadcastMethod, TelegramMethod } from '../../telegram/types.js';
import { validationError } from '../errors.js';

export const chatIdSchema = z
  .union([z.string(), z.number().int()])
  .transform((val) => String(val).trim())
  .refine(
    (val) => val.length >= 1 && val.length <= 128 && (/^-?\d+$/.test(val) || /^@[a-zA-Z0-9_]{3,}$/.test(val)),
    'chatId must be a numeric Telegram chat ID or @username',
  );

function isPrivateIpv4Octets(a: number, b: number): boolean {
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  return false;
}

function extractMappedIpv4FromIpv6(ip6: string): [number, number] | null {
  // Dotted-decimal form: ::ffff:127.0.0.1
  const dotted = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/i.exec(ip6);
  if (dotted) {
    return [Number(dotted[1]), Number(dotted[2])];
  }
  // Normalized WHATWG URL hex form: ::ffff:7f00:1 or 0:0:0:0:0:ffff:7f00:1
  const hex = /^(?:::ffff:|(?:0+:){5}ffff:)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip6);
  if (hex) {
    const hi = Number.parseInt(hex[1]!, 16);
    const a = (hi >> 8) & 0xff;
    const b = hi & 0xff;
    return [a, b];
  }
  return null;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');

  if (
    !lower ||
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.local') ||
    lower === '0.0.0.0' ||
    lower === '::1' ||
    lower === '::'
  ) {
    return true;
  }

  const ipType = isIP(lower);
  if (ipType === 4) {
    const parts = lower.split('.').map(Number);
    const [a, b] = parts;
    if (a === undefined || b === undefined) return true;
    return isPrivateIpv4Octets(a, b);
  }

  if (ipType === 6) {
    // Check IPv4-mapped IPv6 (both hex and dotted forms)
    const mapped = extractMappedIpv4FromIpv6(lower);
    if (mapped) {
      return isPrivateIpv4Octets(mapped[0], mapped[1]);
    }
    // Unspecified / loopback / ULA (fc00::/7) / Link-local (fe80::/10 = fe80..febf)
    if (
      lower === '::1' ||
      lower === '::' ||
      /^(0+:){7}0*1?$/.test(lower) ||
      /^f[cd][0-9a-f]{2}:/.test(lower) ||
      /^fe[89ab][0-9a-f]:/.test(lower)
    ) {
      return true;
    }
    return false;
  }

  return false;
}

export function isAllowedMediaRef(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;

  if (trimmed.includes('://')) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return false;
    }
    if (parsed.protocol !== 'https:') {
      return false;
    }
    if (!parsed.hostname || isPrivateOrLocalHostname(parsed.hostname)) {
      return false;
    }
    return true;
  }

  // Telegram file_id: non-whitespace identifier (1..256 chars)
  return /^[A-Za-z0-9_-]{1,256}$/.test(trimmed);
}

const mediaRefSchema = z
  .string()
  .min(1)
  .max(2048)
  .refine(
    isAllowedMediaRef,
    'Must be a valid Telegram file_id or a public https:// URL (http://, localhost, and private IPs are forbidden)',
  );

const parseModeSchema = z.enum(['HTML', 'MarkdownV2', 'Markdown']).optional();
const commonOptionalFields = {
  parse_mode: parseModeSchema,
  reply_markup: z.record(z.unknown()).optional(),
  disable_notification: z.boolean().optional(),
  protect_content: z.boolean().optional(),
  message_thread_id: z.number().int().positive().optional(),
};

export const sendMessagePayloadSchema = z
  .object({
    text: z.string().min(1).max(4096),
    entities: z.array(z.record(z.unknown())).optional(),
    link_preview_options: z.record(z.unknown()).optional(),
    ...commonOptionalFields,
  })
  .strict();

export const sendPhotoPayloadSchema = z
  .object({
    photo: mediaRefSchema,
    caption: z.string().max(1024).optional(),
    caption_entities: z.array(z.record(z.unknown())).optional(),
    ...commonOptionalFields,
  })
  .strict();

export const sendDocumentPayloadSchema = z
  .object({
    document: mediaRefSchema,
    caption: z.string().max(1024).optional(),
    caption_entities: z.array(z.record(z.unknown())).optional(),
    ...commonOptionalFields,
  })
  .strict();

export const copyMessagePayloadSchema = z
  .object({
    from_chat_id: chatIdSchema,
    message_id: z.number().int().positive(),
    caption: z.string().max(1024).optional(),
    caption_entities: z.array(z.record(z.unknown())).optional(),
    ...commonOptionalFields,
  })
  .strict();

export const editMessageTextPayloadSchema = z
  .object({
    message_id: z.number().int().positive(),
    text: z.string().min(1).max(4096),
    parse_mode: parseModeSchema,
    entities: z.array(z.record(z.unknown())).optional(),
    reply_markup: z.record(z.unknown()).optional(),
    link_preview_options: z.record(z.unknown()).optional(),
  })
  .strict();

export const deleteMessagePayloadSchema = z
  .object({
    message_id: z.number().int().positive(),
  })
  .strict();

export const telegramMethodSchema = z.enum(TELEGRAM_METHODS);
export const broadcastMethodSchema = z.enum(BROADCAST_METHODS);

const payloadValidators: Record<TelegramMethod, z.ZodType<Record<string, unknown>>> = {
  sendMessage: sendMessagePayloadSchema,
  sendPhoto: sendPhotoPayloadSchema,
  sendDocument: sendDocumentPayloadSchema,
  copyMessage: copyMessagePayloadSchema,
  editMessageText: editMessageTextPayloadSchema,
  deleteMessage: deleteMessagePayloadSchema,
};

export function validateTelegramPayload(
  method: TelegramMethod | BroadcastMethod,
  rawPayload: Record<string, unknown>,
): Record<string, unknown> {
  const schema = payloadValidators[method];
  const parsed = schema.safeParse(rawPayload);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const fieldPath = firstIssue?.path.join('.') || 'payload';
    throw validationError(
      `Invalid payload for method '${method}': ${fieldPath} — ${firstIssue?.message ?? 'invalid value'}`,
      { issues: parsed.error.issues },
    );
  }
  return parsed.data;
}
