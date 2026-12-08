<p align="center">
  <img src="./docs/assets/logo.png" alt="tgcloud-kit logo" width="88" height="88" />
</p>

<h1 align="center">tgcloud-kit</h1>

> **English README** · **[📖 Step-by-Step Guide (EN)](./docs/GUIDE.md)** &nbsp;|&nbsp; **[Русский README](./README.ru.md)** · **[📖 Пошаговое руководство (RU)](./docs/GUIDE.ru.md)**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js 22](https://img.shields.io/badge/Node.js-22%20LTS-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![PostgreSQL 16](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![No Redis](https://img.shields.io/badge/Redis-Not%20Required-brightgreen)](#key-features)

**Open-source Cron, delayed timers, persistent queues & safe broadcaster** built for **Telegram Serverless (`tgcloud.ai`)** and standard Telegram Bot API.

Drop one zero-npm file into your bot — schedule reminders, recurring cron jobs, and safe 50k-user broadcasts with automatic Telegram rate-limit protection, `429 retry_after` recovery, and `403` blocked-chat collection.

---

### Free Public Beta (Try Without a Server)

Don't want to spin up a VPS right now? Try the hosted **Public Beta** for free:

- **Dashboard:** https://kit.31.58.181.124.sslip.io:8443/
- **Interactive API Docs (Swagger):** https://kit.31.58.181.124.sslip.io:8443/docs
- **Free Beta Quota:** **25,000 messages / month** per account (no credit card required).
- Need a higher limit for a real bot during beta or want to share feedback? Message **[@w4nss](https://t.me/w4nss)** on Telegram or open a **[GitHub Issue](https://github.com/w4nss/tgcloud-kit/issues)**.

---

## Dashboard Preview

**Jobs & Timezone-Aware Cron Schedules** (built-in EN / RU UI switcher):
![tgcloud-kit Jobs & Cron Dashboard](./docs/assets/dashboard-jobs.png)

**Safe Broadcasts (up to 50k users), live progress & `403 blocked_chats` CSV export:**
![tgcloud-kit Safe Broadcasts Dashboard](./docs/assets/dashboard-broadcasts.png)

---

## Why `tgcloud-kit` Exists

[Telegram Serverless (`tgcloud.ai`)](https://core.telegram.org/bots/serverless) wakes your bot only when a user sends an update — it has **no built-in cron, no delayed timers, no background queues, and no public inbound HTTP webhooks** (`tgcloud/endpoints/*` strictly require Mini App `initData`).

`tgcloud-kit` solves this via **Push → Delivery**:

| Need | `tgcloud.ai` alone | `tgcloud.ai` + `tgcloud-kit` |
|---|---|---|
| Delayed reminder ("ping user in 2 hours") | Not possible (handler exits) | `kit.schedule({ delaySeconds: 7200, ... })` |
| Daily/weekly notifications (Cron + timezone) | Not possible | `kit.upsertCron('daily', { cron: '0 9 * * *', timezone: 'Europe/Berlin', ... })` |
| Broadcast to 10,000+ users without `429` bans | Timeout / rate-limit errors | `kit.broadcast({ chatIds, method: 'copyMessage', skipBlocked: true })` |
| Track `403 Forbidden` (blocked bot) users | Manual handling | Automatic `blocked_chats` list + `GET /v1/blocked-chats` + CSV export |
| Survive restarts without losing timers | N/A | Persistent PostgreSQL + `pg-boss` (zero Redis) |

> **Honest note:** An external scheduler cannot directly mutate SQLite inside `tgcloud`, but it covers ~90% of real bot workflows — reminders, quiz timeouts, onboarding drips, scheduled digests, and safe broadcasts.

---

## Key Features

- **Zero Redis, tiny footprint:** 1 Node.js 22 container (`Fastify + Drizzle + pg-boss` + built-in React dashboard) + `PostgreSQL 16` + optional `Caddy` auto-HTTPS. Runs comfortably on a 1 vCPU / 1 GB RAM VPS.
- **Zero-npm `tgcloud` client:** [`client/tgcloud-kit.js`](./client/tgcloud-kit.js) uses **only** `sdk/fetch` (no npm packages, no `fs`, no `Buffer`, no `node:crypto`).
- **Telegram rate-limit protection out of the box:**
  - `<= 25 msg/s` per bot (configurable `1..28`), `<= 1 msg/s` per private chat, `<= 18 msg/min` per group/channel — with independent per-chat queues (no cross-chat head-of-line blocking).
  - Adaptive bot-wide pause on HTTP `429 retry_after`, exponential backoff on `5xx`, automatic `401 Unauthorized` token invalidation + instant recovery after token rotation.
- **Supported Bot API methods:** `sendMessage`, `sendPhoto`, `sendDocument`, `copyMessage`, `editMessageText`, `deleteMessage` (broadcasts support the 4 delivery methods).
- **Security-first design:**
  - Bot tokens encrypted at rest with **AES-256-GCM** (unique 12-byte IV + auth tag) and never returned in API responses or logs (Pino redaction + regex sanitizer).
  - API keys stored only as **SHA-256** hashes (`tgck_live_...` shown once).
  - Strict SSRF guard on media URLs, CSRF origin/header checks, `HttpOnly` session cookies, CSV formula-injection neutralization.
- **Hybrid Open Core (`MIT`):**
  - `AUTH_MODE=single` — Self-Hosted with `ADMIN_SECRET` (unlimited, your tokens never leave your VPS).
  - `AUTH_MODE=multi` — Multi-tenant Cloud with email/password registration, `ALLOW_REGISTRATION` kill-switch, and per-user monthly quotas.

---

## 30-Second Quickstart for `tgcloud.ai`

1. Open your dashboard (Public Beta or self-hosted) → **Connect Bot** → paste your `@BotFather` `BOT_TOKEN` → copy your one-time `API_KEY` (`tgck_live_...`).
2. Copy [`client/tgcloud-kit.js`](./client/tgcloud-kit.js) into `tgcloud/lib/tgcloud-kit.js` of your bot.
3. Call from any `tgcloud/handlers/*.js` or `tgcloud/endpoints/*.js`:

```js
import { api } from 'sdk';
import { createKit } from 'lib/tgcloud-kit';

const kit = createKit({
  baseUrl: 'https://kit.31.58.181.124.sslip.io:8443', // or your self-hosted domain
  apiKey: 'tgck_live_YOUR_API_KEY',
});

export default async function (message) {
  const job = await kit.schedule({
    chatId: message.chat.id,
    delaySeconds: 300,
    method: 'sendMessage',
    payload: { text: 'Reminder: 5 minutes are up!' },
    idempotencyKey: `remind_${message.chat.id}_${message.message_id}`,
  });

  await api.sendMessage({
    chat_id: message.chat.id,
    text: `Scheduled for ${job.runAt}`,
  });
}
```

See the full working demo bot (`/start`, `/remind`, `/cancel`, `/daily`, `/broadcast`) in [`examples/tgcloud-demo/`](./examples/tgcloud-demo/).

---

## Self-Hosted Deploy in 1 Minute (Docker)

Requirements: any VPS with Docker (`1 vCPU / 1+ GB RAM`).

```bash
git clone https://github.com/w4nss/tgcloud-kit.git
cd tgcloud-kit
cp .env.example .env
```

Generate secrets and put them in `.env`:

```bash
openssl rand -hex 32   # -> ENCRYPTION_MASTER_KEY (exact 64 hex chars)
openssl rand -hex 16   # -> POSTGRES_PASSWORD (URL-safe alphanumeric)
openssl rand -hex 16   # -> ADMIN_SECRET (min 16 chars, for AUTH_MODE=single)
```

Set `DOMAIN=kit.yourdomain.com` (point DNS `A` record to your VPS IP) and `APP_ORIGIN=https://kit.yourdomain.com` in `.env`, then start:

```bash
# Clean VPS (includes Caddy with automatic Let's Encrypt HTTPS on 80/443)
docker compose up -d --build
```

Already running Nginx Proxy Manager, Traefik, or Xray on ports 80/443? Use [`docker-compose.proxy.yml`](./docker-compose.proxy.yml) — it skips Caddy, binds zero host ports, and attaches `tgcloud_kit_app:3000` to your external Docker proxy network (`PROXY_NETWORK=proxy-network`):

```bash
docker compose -f docker-compose.proxy.yml up -d --build
```

*(Drizzle SQL migrations run automatically on every container start.)*

---

## Backup & Local Development

**One-command PostgreSQL backup:**
```bash
docker compose exec -T postgres pg_dump -U tgcloud tgcloud_kit | gzip > backup_$(date +%F).sql.gz
```

**Local dev & full verification gate (TypeScript + Vite build + 45 integration/security tests on real Postgres via PGlite):**
```bash
npm install
npm --prefix web install
npm run check
```

Architecture & specs: [`docs/SPEC.md`](./docs/SPEC.md) · [`docs/STATE_MACHINE.md`](./docs/STATE_MACHINE.md) · [`docs/API_CONTRACT.md`](./docs/API_CONTRACT.md) · [`docs/SECURITY_RULES.md`](./docs/SECURITY_RULES.md).

---

## Roadmap & Feedback

- [x] Delayed timers (`POST /v1/jobs`) with idempotency keys & cancellation
- [x] Recurring timezone-aware Cron (`PUT /v1/crons/:name`)
- [x] Safe rate-limited broadcasts (up to 50,000 chats) + auto `403 blocked_chats` & streaming CSV export
- [x] React Dashboard + Swagger UI + Self-Hosted / Multi-Tenant Cloud modes
- [ ] **Module 2 (planned):** SQLite Admin + 1-Click Backup companion for `tgcloud.ai`

If `tgcloud-kit` saves you time, please consider giving it a **Star** ⭐ — feedback and PRs are very welcome via [GitHub Issues](https://github.com/w4nss/tgcloud-kit/issues) or Telegram **[@w4nss](https://t.me/w4nss)**.

## License
MIT — see [`LICENSE`](./LICENSE).
