# tgcloud-kit — Step-by-Step User Guide (English)

> **English Guide** | **[Русское руководство](./GUIDE.ru.md)** | [Main README](../README.md)

This guide walks you through everything from scratch — from getting a Telegram bot token to sending your first delayed reminder, recurring Cron job, and safe broadcast.

---

## 1. How It Works (in Plain English)

In Telegram, a user must press **Start (`/start`)** once to allow your bot to message them.
After that:

- **Without `tgcloud-kit` (on `tgcloud.ai`):** your bot only wakes up when the user writes something, runs for ~1 second, and shuts down. It cannot wake up 2 hours later to send a reminder, cannot run daily at 09:00, and cannot safely message 10,000 subscribers without timing out or hitting `429 Too Many Requests`.
- **With `tgcloud-kit`:** while your bot is awake for 1 second, it sends one lightweight HTTP request to `tgcloud-kit` (*"deliver this message in 2 hours"* or *"send this every day at 09:00"* or *"broadcast to these 10,000 chat IDs"*). `tgcloud-kit` stores the task safely in PostgreSQL (`pg-boss`) and delivers it automatically at the right time while respecting all Telegram speed limits.

---

## 2. Quick Start via Free Public Beta (2 Minutes, No Server)

### Step 1. Get your `BOT_TOKEN` from `@BotFather`
1. Open [@BotFather](https://t.me/BotFather) in Telegram.
2. For an **existing bot**: send `/token` and pick your bot.
   For a **new bot**: send `/newbot`, choose a display name, and choose a username ending in `bot` (e.g. `my_cool_reminder_bot`).
3. Copy the token string looking like `1234567890:AAH...`.

> Keep your `BOT_TOKEN` private. `tgcloud-kit` encrypts it with **AES-256-GCM** and never returns it in API responses or logs.

### Step 2. Create an account in the Dashboard
1. Open **https://kit.31.58.181.124.sslip.io:8443/** *(use the `EN | RU` toggle in the top-right corner if needed)*.
2. Switch to the **Sign up** tab, enter your email and a password (min 8 chars), and click **Create account**.
3. You immediately get **25,000 free messages/month** during Public Beta (no credit card).

### Step 3. Connect your bot & save your API key
1. Click **Connect Bot** (or **Connect first bot**).
2. Fill in:
   - **Project name:** any name (e.g. `Reminder Bot`).
   - **BOT_TOKEN:** paste your token from `@BotFather`.
   - **Rate limit:** leave `25` msg/s (safe Telegram default).
3. Click **Create project** — the server verifies your token via Telegram `getMe`.
4. **Copy the `tgck_live_...` API key** from the popup and store it safely — it is shown **exactly once** (only its SHA-256 hash is stored in the database).

### Step 4. Send your first real 10-second test reminder
1. Open your bot in Telegram and press **Start** (`/start`) so Telegram allows the bot to message you.
2. Find your numeric Telegram `chatId` (for example, message [@userinfobot](https://t.me/userinfobot)).
3. Run this command in your terminal (replace `YOUR_API_KEY` and `YOUR_CHAT_ID`):

```bash
curl -X POST https://kit.31.58.181.124.sslip.io:8443/v1/jobs \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "chatId": "YOUR_CHAT_ID",
    "delaySeconds": 10,
    "method": "sendMessage",
    "payload": { "text": "Hello from tgcloud-kit! Delivered 10 seconds later." },
    "idempotencyKey": "first-test-1"
  }'
```

Wait 10 seconds — the message arrives in Telegram, and the **Jobs & Cron** tab in the dashboard switches to green **`sent`**.

---

## 3. Connect to Your `tgcloud.ai` Bot (Zero npm Dependencies)

1. Copy the single file [`client/tgcloud-kit.js`](../client/tgcloud-kit.js) into your `tgcloud` project at `tgcloud/lib/tgcloud-kit.js`.
   It uses **only** `sdk/fetch` — no npm packages, no `fs`, no `Buffer`, no `node:crypto`.
2. Initialize the client and use it inside any `tgcloud/handlers/*.js` or `tgcloud/endpoints/*.js`:

```js
import { api } from 'sdk';
import { createKit } from 'lib/tgcloud-kit';

const kit = createKit({
  baseUrl: 'https://kit.31.58.181.124.sslip.io:8443', // or your self-hosted domain
  apiKey: 'tgck_live_YOUR_API_KEY',
});
```

### A. Delayed Timer (`kit.schedule`)
```js
const job = await kit.schedule({
  chatId: message.chat.id,
  delaySeconds: 7200, // 2 hours (or pass ISO `runAt: '2026-12-31T20:00:00Z'`)
  method: 'sendMessage',
  payload: {
    text: 'Your webinar starts in 10 minutes!',
    parse_mode: 'HTML',
  },
  idempotencyKey: `webinar_${message.chat.id}_20261231`,
});

// Need to cancel before it fires?
await kit.cancelJob(job.id);
```

### B. Recurring Cron Schedule (`kit.upsertCron`)
```js
await kit.upsertCron('morning_digest', {
  cron: '0 9 * * *',          // Every day at 09:00
  timezone: 'Europe/Berlin',  // Any IANA timezone
  chatId: '-1001234567890',   // User, group, or channel
  method: 'sendMessage',
  payload: { text: 'Good morning! Here is your daily update.' },
});

// Pause / delete anytime:
await kit.setCronEnabled('morning_digest', false);
await kit.deleteCron('morning_digest');
```

### C. Safe Broadcast (`kit.broadcast`)
Supports up to **50,000 chat IDs** per campaign (`sendMessage`, `sendPhoto`, `sendDocument`, `copyMessage`):

```js
const campaign = await kit.broadcast({
  name: 'December release',
  chatIds: ['111111', '222222', '333333'],
  method: 'copyMessage',
  payload: { from_chat_id: '-100999888777', message_id: 42 },
  skipBlocked: true, // Automatically skips known 403 blocked chats
  idempotencyKey: 'release_dec_2026',
});

// Monitor live progress in the Broadcasts & Logs tab or via API:
const status = await kit.getBroadcast(campaign.id);
// Stop a running campaign and refund remaining quota:
await kit.cancelBroadcast(campaign.id);
```

### D. Auto-Unblock Returning Users (`/start`)
When a user blocks your bot (`403 Forbidden`), `tgcloud-kit` saves them to `blocked_chats` and skips them in future broadcasts. If the user later returns and presses `/start`, clear them with 1 line:

```js
await kit.unblockChat(message.chat.id);
```

You can also export all blocked users anytime from the **Broadcasts & Logs → Download `blocked_chats.csv`** button or via `kit.getBlockedChats()`.

See a complete working bot example in [`examples/tgcloud-demo/`](../examples/tgcloud-demo/).

---

## 4. Self-Hosting on Your Own VPS (Unlimited, MIT)

### Option A. Clean VPS with Automatic HTTPS (Caddy on ports 80/443)
1. Point your domain's DNS `A` record (e.g. `kit.yourdomain.com`) to your VPS IP.
2. On your VPS (Ubuntu/Debian with Docker):
```bash
git clone https://github.com/w4nss/tgcloud-kit.git
cd tgcloud-kit
cp .env.example .env

# Generate 3 strong secrets:
openssl rand -hex 32   # -> ENCRYPTION_MASTER_KEY (64 hex chars)
openssl rand -hex 16   # -> POSTGRES_PASSWORD (URL-safe)
openssl rand -hex 16   # -> ADMIN_SECRET (dashboard password for AUTH_MODE=single)
```
3. Edit `.env` (`nano .env`) and set `DOMAIN=kit.yourdomain.com`, `APP_ORIGIN=https://kit.yourdomain.com`, and the 3 generated secrets.
4. Start the stack:
```bash
docker compose up -d --build
docker compose logs -f app
```
Database migrations run automatically on startup. Open `https://kit.yourdomain.com/` and log in with `ADMIN_SECRET`.

### Option B. VPS Already Running Nginx Proxy Manager / Traefik / Xray
If ports `80` or `443` are already taken on your VPS, use [`docker-compose.proxy.yml`](../docker-compose.proxy.yml) — it skips Caddy, binds zero host ports, and attaches `tgcloud_kit_app:3000` to your existing Docker proxy network:
```bash
# In .env set:
#   APP_ORIGIN=https://your-proxy-url
#   PROXY_NETWORK=proxy-network
docker compose -f docker-compose.proxy.yml up -d --build
```
Then add a Proxy Host in Nginx Proxy Manager pointing to `http://tgcloud_kit_app:3000` (with `client_max_body_size 6m;` if you send large broadcasts).

### Switching Between `single` (Personal) and `multi` (Cloud) Mode
- `AUTH_MODE=single` — personal self-hosted mode (login via `ADMIN_SECRET`, no monthly quota).
- `AUTH_MODE=multi` — multi-tenant mode (email + password registration, controlled by `ALLOW_REGISTRATION=true|false` and `FREE_MONTHLY_LIMIT=25000`).

---

## 5. FAQ & Troubleshooting

- **What happens if Telegram returns `401 Unauthorized` (revoked bot token)?**
  `tgcloud-kit` automatically marks the project `invalid_token`, stops active broadcasts, and refunds remaining quota. In the dashboard, click **Token** on that project, paste the new `@BotFather` token, and it immediately returns to `active`.
- **Will my timers survive a VPS reboot?**
  Yes. Everything lives in PostgreSQL (`pg-boss`), and on startup `tgcloud-kit` automatically recovers interrupted jobs and broadcasts.
- **Can I use `tgcloud-kit` with regular Node.js / Python (`aiogram`) / Go bots outside `tgcloud.ai`?**
  Yes! `/v1/*` is a standard JSON REST API documented at `/docs` (Swagger UI). Any language that can send HTTP `POST` requests with `Authorization: Bearer tgck_live_...` works out of the box.
- **How do I back up PostgreSQL?**
  ```bash
  docker compose exec -T postgres pg_dump -U tgcloud tgcloud_kit | gzip > backup_$(date +%F).sql.gz
  ```

---

## Need Help or a Higher Beta Limit?

- Telegram: **[@w4nss](https://t.me/w4nss)**
- Bug reports & feature requests: **[GitHub Issues](https://github.com/w4nss/tgcloud-kit/issues)**
