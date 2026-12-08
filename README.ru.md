<p align="center">
  <img src="./docs/assets/logo.png" alt="tgcloud-kit logo" width="88" height="88" />
</p>

<h1 align="center">tgcloud-kit</h1>

> **[English README](./README.md)** · **[📖 Step-by-Step Guide (EN)](./docs/GUIDE.md)** &nbsp;|&nbsp; **Русский README** · **[📖 Пошаговое руководство (RU)](./docs/GUIDE.ru.md)**

Open-source **Cron, отложенные таймеры, очереди и безопасный рассыльщик** для ботов на **Telegram Serverless (`tgcloud.ai`)** и стандартном Telegram Bot API.

---

### Бесплатная Public Beta (можно попробовать без своего сервера)

- **Веб-дашборд:** https://kit.31.58.181.124.sslip.io:8443/
- **Swagger API Docs:** https://kit.31.58.181.124.sslip.io:8443/docs
- **Лимит в бете:** **25 000 сообщений / месяц** бесплатно на аккаунт (без привязки карты).
- Нужен больший лимит для рабочего бота или есть идеи/вопросы? Пишите в Telegram **[@w4nss](https://t.me/w4nss)** или в **[GitHub Issues](https://github.com/w4nss/tgcloud-kit/issues)**.

---

## Интерфейс дашборда

**Очередь отложенных задач и Cron-расписания с таймзонами** (встроенный переключатель `EN | RU`):
![Дашборд tgcloud-kit — Задачи и Cron](./docs/assets/dashboard-jobs.png)

**Безопасные рассылки до 50 000 пользователей, прогресс в реальном времени и выгрузка `403 blocked_chats.csv`:**
![Дашборд tgcloud-kit — Безопасные рассылки](./docs/assets/dashboard-broadcasts.png)

---

## Зачем нужен `tgcloud-kit`

В [Telegram Serverless (`tgcloud.ai`)](https://core.telegram.org/bots/serverless) бот «спит» и просыпается только когда пользователь прислал сообщение — встроенного `cron`, отложенных таймеров, очередей и открытых входящих HTTP-вебхуков там нет (`tgcloud/endpoints/*` требуют валидную `initData` Mini App).

`tgcloud-kit` работает по схеме **Push → Delivery**:
1. Ваш бот на `tgcloud` за доли секунды отправляет задачу на `tgcloud-kit` через встроенный `sdk/fetch` ([`client/tgcloud-kit.js`](./client/tgcloud-kit.js)).
2. `tgcloud-kit` надёжно хранит задачу в PostgreSQL (`pg-boss`, без Redis), переживает перезагрузки сервера и в нужное время сам доставляет сообщения через Telegram Bot API (`sendMessage`, `sendPhoto`, `sendDocument`, `copyMessage`, `editMessageText`, `deleteMessage`).
3. Сервис сам держит лимиты Telegram (`<= 25 msg/s` на бота, `<= 1 msg/s` в личку, `<= 18 msg/min` в группу), автоматически пережидает `429 retry_after`, повторяет при `5xx` и собирает заблокировавших бота пользователей (`403`) в `blocked_chats` с выгрузкой в CSV.

---

## Быстрый старт за 30 секунд для `tgcloud.ai`

1. Откройте дашборд (Public Beta или свой сервер) → **«Подключить бота»** → вставьте `BOT_TOKEN` от `@BotFather` → сохраните одноразовый `API_KEY` (`tgck_live_...`).
2. Скопируйте один zero-npm файл [`client/tgcloud-kit.js`](./client/tgcloud-kit.js) в `tgcloud/lib/tgcloud-kit.js` вашего бота.
3. Вызывайте из любого `tgcloud/handlers/*.js` или `tgcloud/endpoints/*.js`:

```js
import { api } from 'sdk';
import { createKit } from 'lib/tgcloud-kit';

const kit = createKit({
  baseUrl: 'https://kit.31.58.181.124.sslip.io:8443', // или ваш домен
  apiKey: 'tgck_live_ВАШ_КЛЮЧ',
});

export default async function (message) {
  const job = await kit.schedule({
    chatId: message.chat.id,
    delaySeconds: 300,
    method: 'sendMessage',
    payload: { text: 'Напоминание через 5 минут!' },
    idempotencyKey: `remind_${message.chat.id}_${message.message_id}`,
  });

  await api.sendMessage({
    chat_id: message.chat.id,
    text: `Запланировано на ${job.runAt}`,
  });
}
```

Полный готовый демо-бот (`/start`, `/remind`, `/cancel`, `/daily`, `/broadcast`) лежит в [`examples/tgcloud-demo/`](./examples/tgcloud-demo/).

---

## Self-Hosted деплой на свой VPS за 1 минуту

Требуется любой VPS с Docker (`1 vCPU / 1+ GB RAM`). Без Redis.

```bash
git clone https://github.com/w4nss/tgcloud-kit.git
cd tgcloud-kit
cp .env.example .env
```

Сгенерируйте ключи и пропишите их в `.env`:

```bash
openssl rand -hex 32   # -> ENCRYPTION_MASTER_KEY (ровно 64 hex-символа)
openssl rand -hex 16   # -> POSTGRES_PASSWORD (URL-безопасный пароль)
openssl rand -hex 16   # -> ADMIN_SECRET (мин. 16 символов для AUTH_MODE=single)
```

Запуск на чистом VPS (со встроенным Caddy авто-HTTPS на 80/443):

```bash
docker compose up -d --build
```

Если на VPS уже работает внешний reverse proxy (Nginx Proxy Manager / Traefik / Xray на портах 80/443), используйте [`docker-compose.proxy.yml`](./docker-compose.proxy.yml) — он не запускает Caddy и подключает контейнер `tgcloud_kit_app:3000` в общую Docker-сеть (`PROXY_NETWORK=proxy-network`):

```bash
docker compose -f docker-compose.proxy.yml up -d --build
```

*(SQL-миграции Drizzle применяются автоматически при старте контейнера.)*

---

## Безопасность, бэкап и разработка

- Все `BOT_TOKEN` шифруются **AES-256-GCM** с уникальным 12-байтным IV и никогда не возвращаются в UI и не попадают в логи.
- Клиентские `API_KEY` хранятся в БД только как `SHA-256` хэш.
- Защита от SSRF на медиа-URL, CSRF-проверки, потоковый CSV с защитой от формул Excel, автоочистка старых записей (`RETENTION_DAYS=30`).

**Бэкап PostgreSQL одной командой:**
```bash
docker compose exec -T postgres pg_dump -U tgcloud tgcloud_kit | gzip > backup_$(date +%F).sql.gz
```

**Локальная проверка (типы + сборка + все 45 автотестов на PGlite):**
```bash
npm install
npm --prefix web install
npm run check
# При разработке UI через Vite dev-сервер (npm run dev:web на :5173)
# задайте APP_ORIGIN=http://localhost:5173 в .env для проверки CSRF Origin.
```

Архитектура: [`docs/SPEC.md`](./docs/SPEC.md) · [`docs/STATE_MACHINE.md`](./docs/STATE_MACHINE.md) · [`docs/API_CONTRACT.md`](./docs/API_CONTRACT.md) · [`docs/SECURITY_RULES.md`](./docs/SECURITY_RULES.md).

## Лицензия
MIT — см. [`LICENSE`](./LICENSE).
