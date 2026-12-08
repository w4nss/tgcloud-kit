---
name: tgcloud-kit
description: >-
  Add delayed timers, timezone-aware Cron schedules, persistent queues, and
  rate-limit-safe broadcasts (up to 50k users with automatic 429 retry_after
  handling and 403 blocked-chat tracking) to Telegram Serverless (tgcloud.ai)
  or any Telegram Bot API bot using tgcloud-kit. Use when building reminders,
  scheduled messages, drip campaigns, or mass broadcasts in Telegram bots.
---

# tgcloud-kit Integration Skill

Use this skill when a user wants to add **delayed reminders**, **recurring Cron schedules**, or **rate-limit-safe mass broadcasts** to a Telegram bot — especially on **Telegram Serverless (`tgcloud.ai`)**, where handlers exit immediately after each update and cannot sleep or run background timers.

- **Repository (MIT):** https://github.com/w4nss/tgcloud-kit
- **Free Public Beta (25,000 msgs/month, no credit card):** https://kit.31.58.181.124.sslip.io:8443/
- **OpenAPI / Swagger UI:** https://kit.31.58.181.124.sslip.io:8443/docs

---

## Core Architecture (Push -> Delivery)

`tgcloud.ai` has no built-in `cron`, no delayed timers, and no public inbound webhooks (`tgcloud/endpoints/*` require Mini App `initData`), while outbound HTTP via `sdk/fetch` is supported.

1. When the bot handles a user message or action, it pushes a lightweight JSON request to `tgcloud-kit` (`POST /v1/jobs`, `PUT /v1/crons/:name`, or `POST /v1/broadcasts`).
2. `tgcloud-kit` stores the task durably in PostgreSQL (`pg-boss`, zero Redis) and delivers it to Telegram Bot API on schedule while enforcing Telegram rate limits (`<= 25 msg/s` per bot, `<= 1 msg/s` per private chat, `<= 18 msg/min` per group/channel).
3. On HTTP `429`, `tgcloud-kit` automatically pauses for `retry_after` and resumes. On HTTP `403`, it records the user in `blocked_chats` so future broadcasts skip them cleanly.

---

## Workflow 1: Integrate into a `tgcloud.ai` (Telegram Serverless) Bot

### Strict `tgcloud.ai` Runtime Constraints
Never violate these rules when editing `tgcloud` bot code:
- **Zero npm packages** in runtime handlers (`tgcloud` V8 sandbox only exposes `'sdk'`, `'sdk/db'`, `'sdk/api'`, `'sdk/fetch'`).
- **No Node built-ins** (`fs`, `Buffer`, `node:crypto`, `process.env`).
- Handler signature in `tgcloud/handlers/message.js` is `export default async function (message, ctx)`.

### Step 1. Copy the zero-npm client
Copy `assets/tgcloud-kit.js` from this skill into the user's project at `tgcloud/lib/tgcloud-kit.js`.

### Step 2. Configure `baseUrl` and `apiKey`
Create (or update) `tgcloud/lib/config.js` (remind the user NOT to commit real API keys to public repos):

```js
export const KIT_CONFIG = {
  // Use the Free Public Beta or the user's self-hosted tgcloud-kit URL
  baseUrl: 'https://kit.31.58.181.124.sslip.io:8443',
  apiKey: 'tgck_live_REPLACE_WITH_PROJECT_API_KEY',
};
```

### Step 3. Wire timers, Cron, broadcasts, and `/start` unblocking

```js
import { api } from 'sdk';
import { KIT_CONFIG } from 'lib/config';
import { TgCloudKitError, createKit } from 'lib/tgcloud-kit';

const kit = createKit(KIT_CONFIG);

// 1. Always clear 403 block flag when a user sends /start
try {
  await kit.unblockChat(message.chat.id);
} catch {
  // Do not block /start if tgcloud-kit is temporarily unreachable
}

// 2. Schedule a delayed reminder (always pass idempotencyKey!)
const job = await kit.schedule({
  chatId: message.chat.id,
  delaySeconds: 3600, // or ISO runAt: '2026-12-31T20:00:00Z'
  method: 'sendMessage',
  payload: { text: 'Reminder: 1 hour has passed!', parse_mode: 'HTML' },
  idempotencyKey: `remind_${message.chat.id}_${message.message_id}`,
});

// 3. Upsert a recurring timezone-aware Cron rule
await kit.upsertCron(`daily_${message.chat.id}`, {
  cron: '0 9 * * *',
  timezone: 'UTC', // Any valid IANA timezone, e.g. 'Europe/Berlin'
  chatId: message.chat.id,
  method: 'sendMessage',
  payload: { text: 'Good morning!' },
});

// 4. Launch a rate-limit-safe broadcast (up to 50,000 chatIds)
const campaign = await kit.broadcast({
  name: 'Product update',
  chatIds: ['111111', '222222', '333333'],
  method: 'copyMessage', // Broadcasts allow: sendMessage, sendPhoto, sendDocument, copyMessage
  payload: { from_chat_id: '-1001234567890', message_id: 42 },
  skipBlocked: true,
  idempotencyKey: `bc_release_v1`,
});
```

Always handle `TgCloudKitError` (`err.status`, `err.code`, `err.message`) gracefully so the bot replies cleanly on `QUOTA_EXCEEDED` (`429`), `PROJECT_NOT_ACTIVE` (`409`), or `VALIDATION_ERROR` (`400`).

---

## Workflow 2: Integrate into Any Non-`tgcloud` Bot (Node.js, Python `aiogram`, Go, curl)

`tgcloud-kit` exposes a standard JSON REST API under `/v1/*` authenticated with `Authorization: Bearer tgck_live_...`.

Read `references/api-reference.md` for all endpoints, allowed Telegram Bot API methods, payload schemas, idempotency rules, and error codes.

Example in Python (`httpx` / `aiogram`):
```python
import httpx

async def schedule_reminder(chat_id: int, text: str, delay_seconds: int, key: str):
    async with httpx.AsyncClient(timeout=15) as client:
        r = await client.post(
            "https://kit.31.58.181.124.sslip.io:8443/v1/jobs",
            headers={"Authorization": f"Bearer {TGCLOUD_KIT_API_KEY}"},
            json={
                "chatId": str(chat_id),
                "delaySeconds": delay_seconds,
                "method": "sendMessage",
                "payload": {"text": text},
                "idempotencyKey": key,
            },
        )
        r.raise_for_status()
        return r.json()
```

---

## Workflow 3: Self-Host `tgcloud-kit` on a User's VPS (1-Minute Docker Deploy)

When the user prefers full self-hosting (MIT, unlimited messages, tokens stay on their server):

1. Clone and configure `.env`:
   ```bash
   git clone https://github.com/w4nss/tgcloud-kit.git
   cd tgcloud-kit
   cp .env.example .env
   openssl rand -hex 32   # -> ENCRYPTION_MASTER_KEY (64 hex chars)
   openssl rand -hex 16   # -> POSTGRES_PASSWORD (URL-safe)
   openssl rand -hex 16   # -> ADMIN_SECRET (min 16 chars for AUTH_MODE=single)
   ```
2. **Clean VPS (built-in Caddy auto-HTTPS on 80/443):**
   Set `DOMAIN` and `APP_ORIGIN=https://<DOMAIN>`, then run:
   ```bash
   docker compose up -d --build
   ```
3. **VPS already running Nginx Proxy Manager / Traefik / Xray on 80/443:**
   Use `docker-compose.proxy.yml` (skips Caddy, binds no host ports, exposes `tgcloud_kit_app:3000` on `PROXY_NETWORK`):
   ```bash
   docker compose -f docker-compose.proxy.yml up -d --build
   ```

---

## Safety & Best Practices Checklist

- **Always set `idempotencyKey`** on `POST /v1/jobs` and `POST /v1/broadcasts` so network retries never send duplicate messages.
- **Never hardcode or log `BOT_TOKEN` or `tgck_live_*` API keys** in public repos.
- **Broadcast method restriction:** `POST /v1/broadcasts` supports only `sendMessage`, `sendPhoto`, `sendDocument`, and `copyMessage` (never `editMessageText` or `deleteMessage`).
- **Media URLs:** For `sendPhoto` / `sendDocument`, pass either a Telegram `file_id` or a public `https://` URL (private IPs / localhost are rejected by the SSRF guard).
- **Onboarding reminder:** Remind the user to connect their `@BotFather` token in the dashboard (Public Beta or self-hosted), copy the one-time `tgck_live_...` API key, and press `/start` in their bot before testing delivery to their own `chatId`.
