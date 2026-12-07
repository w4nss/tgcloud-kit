import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TelegramClient } from '../src/telegram/client.js';
import { TelegramDispatcher, isGroupOrChannelChat } from '../src/telegram/dispatcher.js';
import type { TelegramMethod } from '../src/telegram/types.js';

const FAKE_BOT_TOKEN = '7123456789:AAH_EvilMockSecretToken_9999999999';

interface RecordedCall {
  path: string;
  body: Record<string, unknown>;
  timestampMs: number;
}

type MockResponder = (
  req: IncomingMessage,
  body: Record<string, unknown>,
  res: ServerResponse,
) => void;

describe('TelegramClient & TelegramDispatcher against Evil Mock Telegram API', () => {
  let server: Server;
  let baseUrl: string;
  let calls: RecordedCall[] = [];
  let responder: MockResponder;

  beforeAll(async () => {
    responder = (_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: 101 } }));
    };

    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let parsed: Record<string, unknown> = {};
        if (raw) {
          try {
            parsed = JSON.parse(raw) as Record<string, unknown>;
          } catch {
            parsed = {};
          }
        }
        calls.push({
          path: req.url ?? '',
          body: parsed,
          timestampMs: Date.now(),
        });
        responder(req, parsed, res);
      });
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  beforeEach(() => {
    calls = [];
    responder = (_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: 777 } }));
    };
  });

  it('handles 200 OK for sendMessage, copyMessage, and deleteMessage (boolean result)', async () => {
    const client = new TelegramClient({ baseUrl });

    const sendRes = await client.callMethod(FAKE_BOT_TOKEN, 'sendMessage', '10001', {
      text: 'Hello',
    });
    expect(sendRes).toEqual({ kind: 'sent', telegramMessageId: 777n });
    expect(calls[0]?.body).toEqual({ text: 'Hello', chat_id: '10001' });

    // deleteMessage returns { ok: true, result: true } in real Telegram Bot API
    responder = (_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: true }));
    };
    const delRes = await client.callMethod(FAKE_BOT_TOKEN, 'deleteMessage', '10001', {
      message_id: 777,
    });
    expect(delRes).toEqual({ kind: 'sent', telegramMessageId: null });
  });

  it('validates bot tokens via getMe and blocks disallowed methods (SSRF protection)', async () => {
    responder = (_req, _body, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: true,
          result: { id: 7123456789, is_bot: true, first_name: 'KitBot', username: 'kit_test_bot' },
        }),
      );
    };

    const client = new TelegramClient({ baseUrl });
    const me = await client.getMe(FAKE_BOT_TOKEN);
    expect(me).toEqual({ id: 7123456789n, username: 'kit_test_bot', firstName: 'KitBot' });

    const badMethod = await client.callMethod(
      FAKE_BOT_TOKEN,
      '../../evilMethod' as unknown as TelegramMethod,
      '10001',
      { text: 'x' },
    );
    expect(badMethod.kind).toBe('bad_request');
    expect(calls).toHaveLength(1); // Only getMe hit the server; evil method never made an HTTP call
  });

  it('handles HTTP 429 retry_after by freezing bot queue and succeeding on next dispatch', async () => {
    let attempt = 0;
    responder = (_req, _body, res) => {
      attempt++;
      if (attempt === 1) {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            ok: false,
            error_code: 429,
            description: 'Too Many Requests: retry after 1',
            parameters: { retry_after: 1 },
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: 888 } }));
    };

    const client = new TelegramClient({ baseUrl });
    const dispatcher = new TelegramDispatcher({
      client,
      retryAfterPaddingMs: 50,
    });

    const t0 = Date.now();
    const first = await dispatcher.dispatch({
      projectId: 'proj-429',
      botToken: FAKE_BOT_TOKEN,
      rateLimitPerSec: 25,
      chatId: '20001',
      method: 'sendMessage',
      payload: { text: 'msg 1' },
    });
    expect(first.kind).toBe('rate_limited');
    if (first.kind === 'rate_limited') {
      expect(first.retryAfterSec).toBe(1);
    }
    expect(dispatcher.getPausedUntilMs('proj-429')).toBeGreaterThan(t0 + 900);

    // Next dispatch for the same project must automatically wait for the 429 freeze window
    const second = await dispatcher.dispatch({
      projectId: 'proj-429',
      botToken: FAKE_BOT_TOKEN,
      rateLimitPerSec: 25,
      chatId: '20002',
      method: 'sendMessage',
      payload: { text: 'msg 2' },
    });
    const elapsed = Date.now() - t0;
    expect(second).toEqual({ kind: 'sent', telegramMessageId: 888n });
    expect(elapsed).toBeGreaterThanOrEqual(950);
  });

  it('classifies HTTP 403 (blocked), 401 (invalid_token), 400 (bad_request), and 502 (retryable) without leaking token', async () => {
    const client = new TelegramClient({ baseUrl });

    responder = (_req, _body, res) => {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          ok: false,
          error_code: 403,
          description: 'Forbidden: bot was blocked by the user',
        }),
      );
    };
    const r403 = await client.callMethod(FAKE_BOT_TOKEN, 'sendMessage', '30001', { text: 'hi' });
    expect(r403.kind).toBe('blocked');

    responder = (_req, _body, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }));
    };
    const r401 = await client.callMethod(FAKE_BOT_TOKEN, 'sendMessage', '30001', { text: 'hi' });
    expect(r401.kind).toBe('invalid_token');

    responder = (_req, _body, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({ ok: false, error_code: 400, description: 'Bad Request: chat not found' }),
      );
    };
    const r400 = await client.callMethod(FAKE_BOT_TOKEN, 'sendMessage', '30001', { text: 'hi' });
    expect(r400.kind).toBe('bad_request');

    // Non-JSON 502 error page + simulated token inside description
    responder = (_req, _body, res) => {
      res.writeHead(502, { 'content-type': 'text/html' });
      res.end('<html>502 Bad Gateway</html>');
    };
    const r502 = await client.callMethod(FAKE_BOT_TOKEN, 'sendMessage', '30001', { text: 'hi' });
    expect(r502.kind).toBe('retryable_error');
    if (r502.kind === 'retryable_error') {
      expect(r502.errorCode).toBe(502);
      expect(r502.errorMessage).not.toContain(FAKE_BOT_TOKEN);
    }

    // Network failure containing full URL with bot token must be sanitized
    const failingClient = new TelegramClient({
      baseUrl: 'https://api.telegram.org',
      fetchImpl: async (url) => {
        throw new Error(`connect ECONNREFUSED ${String(url)}`);
      },
    });
    const rNet = await failingClient.callMethod(FAKE_BOT_TOKEN, 'sendMessage', '30001', {
      text: 'hi',
    });
    expect(rNet.kind).toBe('retryable_error');
    if (rNet.kind === 'retryable_error') {
      expect(rNet.errorMessage).not.toContain(FAKE_BOT_TOKEN);
      expect(rNet.errorMessage).toContain('bot[REDACTED]');
    }
  });

  it('enforces global bot rate limit (60 recipients at 20 msg/s never exceeds 20 calls in any 1s window)', async () => {
    let fakeNow = 10_000;
    const dispatchTimestamps: number[] = [];

    const stubClient = {
      callMethod: async () => {
        dispatchTimestamps.push(fakeNow);
        return { kind: 'sent' as const, telegramMessageId: 1n };
      },
    } as unknown as TelegramClient;

    const dispatcher = new TelegramDispatcher({
      client: stubClient,
      now: () => fakeNow,
      sleep: async (ms: number) => {
        fakeNow += ms;
      },
    });

    const promises = Array.from({ length: 60 }, (_, idx) =>
      dispatcher.dispatch({
        projectId: 'proj-speed',
        botToken: FAKE_BOT_TOKEN,
        rateLimitPerSec: 20,
        chatId: String(50000 + idx),
        method: 'sendMessage',
        payload: { text: `hi ${idx}` },
      }),
    );

    await Promise.all(promises);
    expect(dispatchTimestamps).toHaveLength(60);

    // Sliding 1000ms window check across all 60 dispatches
    for (let i = 0; i < dispatchTimestamps.length; i++) {
      const windowEnd = dispatchTimestamps[i]! + 1_000;
      const countInWindow = dispatchTimestamps.filter(
        (t) => t >= dispatchTimestamps[i]! && t < windowEnd,
      ).length;
      expect(countInWindow).toBeLessThanOrEqual(20);
    }

    // 60 messages at 20 msg/s must span at least 2 full seconds (0ms, 1001ms, 2002ms)
    const totalSpan = dispatchTimestamps[59]! - dispatchTimestamps[0]!;
    expect(totalSpan).toBeGreaterThanOrEqual(2_000);
  });

  it('enforces 1 msg/s per private chat and 18 msg/min per group/channel chat', async () => {
    expect(isGroupOrChannelChat('-100123456')).toBe(true);
    expect(isGroupOrChannelChat('@my_channel')).toBe(true);
    expect(isGroupOrChannelChat('123456789')).toBe(false);

    let fakeNow = 50_000;
    const privateTimes: number[] = [];
    const groupTimes: number[] = [];

    const stubClient = {
      callMethod: async (_token: string, _method: TelegramMethod, chatId: string) => {
        if (isGroupOrChannelChat(chatId)) {
          groupTimes.push(fakeNow);
        } else {
          privateTimes.push(fakeNow);
        }
        return { kind: 'sent' as const, telegramMessageId: 1n };
      },
    } as unknown as TelegramClient;

    const dispatcher = new TelegramDispatcher({
      client: stubClient,
      now: () => fakeNow,
      sleep: async (ms: number) => {
        fakeNow += ms;
      },
    });

    // 3 messages to the SAME private chat must take >= 2000ms
    await Promise.all(
      [1, 2, 3].map(() =>
        dispatcher.dispatch({
          projectId: 'proj-chat',
          botToken: FAKE_BOT_TOKEN,
          rateLimitPerSec: 25,
          chatId: '99999',
          method: 'sendMessage',
          payload: { text: 'ping' },
        }),
      ),
    );
    expect(privateTimes[2]! - privateTimes[0]!).toBeGreaterThanOrEqual(2_000);

    // 19 messages to the SAME group chat must push the 19th past 60,000ms
    await Promise.all(
      Array.from({ length: 19 }, () =>
        dispatcher.dispatch({
          projectId: 'proj-group',
          botToken: FAKE_BOT_TOKEN,
          rateLimitPerSec: 25,
          chatId: '-100777888',
          method: 'sendMessage',
          payload: { text: 'group ping' },
        }),
      ),
    );
    expect(groupTimes).toHaveLength(19);
    expect(groupTimes[18]! - groupTimes[0]!).toBeGreaterThanOrEqual(60_000);
  });

  it('dispatches multiple chats concurrently within rate limit without serializing HTTP latency', async () => {
    responder = (_req, _body, res) => {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, result: { message_id: 555 } }));
      }, 150);
    };

    const client = new TelegramClient({ baseUrl });
    const dispatcher = new TelegramDispatcher({ client });

    const t0 = Date.now();
    const results = await Promise.all(
      ['7001', '7002', '7003', '7004', '7005'].map((chatId) =>
        dispatcher.dispatch({
          projectId: 'proj-concurrent',
          botToken: FAKE_BOT_TOKEN,
          rateLimitPerSec: 25,
          chatId,
          method: 'sendMessage',
          payload: { text: 'concurrent' },
        }),
      ),
    );
    const elapsed = Date.now() - t0;

    expect(results.every((r) => r.kind === 'sent')).toBe(true);
    // 5 concurrent 150ms calls should finish in ~150-300ms, NOT ~750ms serialized
    expect(elapsed).toBeLessThan(500);
  });

  it('does not head-of-line block other chats when one chat hits its per-chat cooldown (L3)', async () => {
    const client = new TelegramClient({ baseUrl });
    const dispatcher = new TelegramDispatcher({ client, privateChatCooldownMs: 600 });

    const p1 = dispatcher.dispatch({
      projectId: 'proj-hol',
      botToken: FAKE_BOT_TOKEN,
      rateLimitPerSec: 25,
      chatId: '8001',
      method: 'sendMessage',
      payload: { text: 'msg1' },
    });
    // 2nd message to same chat 8001 must wait ~600ms
    const p2 = dispatcher.dispatch({
      projectId: 'proj-hol',
      botToken: FAKE_BOT_TOKEN,
      rateLimitPerSec: 25,
      chatId: '8001',
      method: 'sendMessage',
      payload: { text: 'msg2' },
    });

    const tOtherStart = Date.now();
    const otherRes = await dispatcher.dispatch({
      projectId: 'proj-hol',
      botToken: FAKE_BOT_TOKEN,
      rateLimitPerSec: 25,
      chatId: '8002',
      method: 'sendMessage',
      payload: { text: 'other chat' },
    });
    const otherElapsed = Date.now() - tOtherStart;

    expect(otherRes.kind).toBe('sent');
    expect(otherElapsed).toBeLessThan(250);
    await Promise.all([p1, p2]);
  });
});
