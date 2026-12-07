# tgcloud-kit

Open-source **Cron, отложенные таймеры, очереди и безопасный рассыльщик** для ботов на **Telegram Serverless (`tgcloud.ai`)** и стандартном Telegram Bot API.

- **Без Redis и лишней инфраструктуры:** 1 контейнер приложения (`Node.js 22 + Fastify + pg-boss`) + `PostgreSQL 16` + `Caddy` (авто-HTTPS).
- **Однофайловый zero-npm клиент:** [`client/tgcloud-kit.js`](./client/tgcloud-kit.js) использует только встроенный `sdk/fetch` из `tgcloud` (никаких `npm`-пакетов, `fs`, `Buffer`, `node:crypto`).
- **Защита лимитов Telegram из коробки:** `<= 25 msg/s` на бота, `<= 1 msg/s` на личный чат, `<= 18 msg/min` на группу, адаптивная пауза на `HTTP 429 retry_after`, автосбор `403` в `blocked_chats` (+ выгрузка в CSV и `skipBlocked: true`).
- **Гибридная модель Open Core:**
  - `AUTH_MODE=single` — Self-Hosted на вашем VPS в 1 команду (вход по `ADMIN_SECRET`, токены ботов не покидают ваш сервер).
  - `AUTH_MODE=multi` — Managed Cloud с регистрацией по Email/паролю, рубильником `ALLOW_REGISTRATION` и настраиваемой месячной квотой (`FREE_MONTHLY_LIMIT`).

---

## Как это работает (и честное ограничение `tgcloud`)

В `tgcloud.ai` нет встроенного `cron`/таймеров и нет открытых входящих HTTP-эндпоинтов (`tgcloud/endpoints/*` требуют валидную `initData` пользователя Mini App и отбивают внешние вызовы с `401`). Зато разрешены исходящие запросы через `sdk/fetch`.

Поэтому `tgcloud-kit` работает по схеме **Push → Delivery**:
1. Ваш бот на `tgcloud` отправляет задачу на `tgcloud-kit` через `sdk/fetch` (`client/tgcloud-kit.js`).
2. `tgcloud-kit` надёжно сохраняет задачу в PostgreSQL (`pg-boss`), переживает перезагрузки VPS и в нужное время сам доставляет сообщение через Telegram Bot API (`sendMessage`, `sendPhoto`, `sendDocument`, `copyMessage`, `editMessageText`, `deleteMessage`).
3. Вы в любой момент можете забрать список заблокировавших бота пользователей (`GET /v1/blocked-chats`) или выгрузить CSV из дашборда.

> **Честное ограничение:** внешний планировщик не может напрямую менять SQLite внутри `tgcloud` по расписанию, но закрывает ~90% практических задач: напоминания, таймауты в квизах, прогревы, регулярные уведомления и безопасные рассылки.

---

## Быстрый запуск за 2 минуты (Self-Hosted или HostVDS Cloud)

Требуется VPS с Docker (`1 vCPU / 1+ GB RAM` достаточно; отлично работает на HostVDS Амстердам рядом с DC Telegram).

```bash
git clone https://github.com/w4nss/tgcloud-kit.git
cd tgcloud-kit
cp .env.example .env
```

Сгенерируйте криптостойкие ключи и пропишите их в `.env`:

```bash
# 64 hex-символа для ENCRYPTION_MASTER_KEY (AES-256-GCM)
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
# или без Node.js:
openssl rand -hex 32
```

Минимальные переменные в `.env`:
- `DOMAIN=kit.yourdomain.com` *(укажите A-запись домена на IP вашего VPS; для теста без домена оставьте `:80`)*
- `APP_ORIGIN=https://kit.yourdomain.com` *(или `http://<IP>` если без домена)*
- `POSTGRES_PASSWORD=<случайный URL-безопасный пароль, например openssl rand -hex 16>`
- `ENCRYPTION_MASTER_KEY=<64 hex-символа>`
- Для **Self-Hosted**: `AUTH_MODE=single` и `ADMIN_SECRET=<минимум 16 символов>`
- Для **Managed Cloud**: `AUTH_MODE=multi`, `ALLOW_REGISTRATION=true`, `FREE_MONTHLY_LIMIT=5000`

Запуск на чистом VPS (со встроенным Caddy авто-HTTPS на 80/443):

```bash
docker compose up -d --build
```

Если на VPS уже работает внешний reverse proxy (Nginx Proxy Manager / Traefik / Xray на портах 80/443), используйте [`docker-compose.proxy.yml`](./docker-compose.proxy.yml) — он не запускает Caddy и подключает контейнер `tgcloud_kit_app:3000` в общую Docker-сеть (`PROXY_NETWORK=proxy-network`):

```bash
docker compose -f docker-compose.proxy.yml up -d --build
```

После старта:
- Веб-дашборд: `https://kit.yourdomain.com/`
- Интерактивный Swagger UI: `https://kit.yourdomain.com/docs`
- Healthcheck: `https://kit.yourdomain.com/health`

*(SQL-миграции применяются автоматически при каждом запуске контейнера `app`.)*

---

## Подключение к боту на `tgcloud`

1. Откройте дашборд → **«Подключить бота»** → введите `BOT_TOKEN` (проверяется через `getMe`, шифруется `AES-256-GCM`) → сохраните одноразовый `API_KEY` (`tgck_live_...`).
2. Скопируйте [`client/tgcloud-kit.js`](./client/tgcloud-kit.js) в `tgcloud/lib/tgcloud-kit.js` вашего бота.
3. Вызывайте из любого `tgcloud/handlers/*.js` или `tgcloud/endpoints/*.js`:

```js
import { api } from 'sdk';
import { createKit } from 'lib/tgcloud-kit';

const kit = createKit({
  baseUrl: 'https://kit.yourdomain.com',
  apiKey: 'tgck_live_...',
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

Полный готовый бот с командами `/start`, `/remind`, `/cancel`, `/daily`, `/broadcast` лежит в [`examples/tgcloud-demo/`](./examples/tgcloud-demo/).

---

## Безопасность и бэкап БД

- Все `BOT_TOKEN` шифруются **AES-256-GCM** с уникальным 12-байтным IV и никогда не возвращаются в UI и не попадают в логи (Pino `redact` + регулярный санитайзер `bot[REDACTED]`).
- Клиентские `API_KEY` хранятся в БД только как `SHA-256` хэш.
- Автоматическая очистка старых записей (`RETENTION_DAYS=30`) не даёт диску VPS переполниться.

**Бэкап PostgreSQL одной командой:**
```bash
docker compose exec -T postgres pg_dump -U tgcloud tgcloud_kit | gzip > backup_$(date +%F).sql.gz
```

---

## Локальная разработка и тесты

```bash
npm install
npm --prefix web install

# Контроль ворот (типы бэка и фронта + сборка + все автотесты на PGlite и моке Telegram API)
npm run check
# При локальной разработке UI через Vite dev-сервер (npm run dev:web на :5173)
# задайте APP_ORIGIN=http://localhost:5173 в .env, чтобы проходила проверка CSRF Origin.
```

Документация архитектуры: [`docs/SPEC.md`](./docs/SPEC.md), [`docs/STATE_MACHINE.md`](./docs/STATE_MACHINE.md), [`docs/API_CONTRACT.md`](./docs/API_CONTRACT.md), [`docs/SECURITY_RULES.md`](./docs/SECURITY_RULES.md).

## Лицензия
MIT — см. [`LICENSE`](./LICENSE).
