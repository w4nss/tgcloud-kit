# tgcloud-kit — Контракт API и клиента (API_CONTRACT.md)

Все запросы и ответы валидируются строгими **Zod-схемами** и публикуются в интерактивном Swagger UI по адресу `/docs` (в `multi`-режиме можно ограничить или оставить публичным для разработчиков).

---

## 1. Общие правила
- **Формат:** `Content-Type: application/json; charset=utf-8`.
- **Даты и время:** строго ISO-8601 в UTC (например, `2026-12-08T09:00:00Z`).
- **Идентификаторы чатов (`chatId`):** передаются как `string` или `number` (внутри нормализуются в `string`), чтобы не терять точность больших 64-битных ID и поддерживать `@channelusername`.
- **Единый формат ошибки:**
  ```json
  {
    "error": {
      "code": "VALIDATION_ERROR",
      "message": "Field 'runAt' must be in the future",
      "details": {}
    }
  }
  ```

---

## 2. Поддерживаемые методы Telegram Bot API (MVP Топ-6)

Каждый объект задачи/cron/рассылки содержит `method` и `payload` (валидируется дискриминированным объединением Zod):

| `method` | Обязательные поля в `payload` | Опциональные поля в `payload` |
| :--- | :--- | :--- |
| `sendMessage` | `text` (1..4096 симв.) | `parse_mode` (`HTML`/`MarkdownV2`/`Markdown`), `entities`, `reply_markup`, `disable_notification`, `protect_content`, `link_preview_options`, `message_thread_id` |
| `sendPhoto` | `photo` (Telegram `file_id` или публичный `https://` URL) | `caption` (0..1024), `parse_mode`, `caption_entities`, `reply_markup`, `disable_notification`, `protect_content`, `message_thread_id` |
| `sendDocument` | `document` (Telegram `file_id` или публичный `https://` URL) | `caption` (0..1024), `parse_mode`, `caption_entities`, `reply_markup`, `disable_notification`, `protect_content`, `message_thread_id` |
| `copyMessage` | `from_chat_id`, `message_id` (int) | `caption`, `parse_mode`, `caption_entities`, `reply_markup`, `disable_notification`, `protect_content`, `message_thread_id` |
| `editMessageText` | `message_id` (int), `text` (1..4096) | `parse_mode`, `entities`, `reply_markup`, `link_preview_options` |
| `deleteMessage` | `message_id` (int) | — |

> **Примечания:**
> - Поле `chat_id` передаётся на верхнем уровне задачи (`chatId`) или массивом (`chatIds` в рассылке) — внутри `payload` его дублировать не нужно (сервер подставляет сам).
> - В `POST /v1/broadcasts` разрешены **только 4 метода рассылки**: `sendMessage`, `sendPhoto`, `sendDocument`, `copyMessage` (`editMessageText` и `deleteMessage` отклоняются с `400 VALIDATION_ERROR`).
> - В `sendPhoto`/`sendDocument` при передаче URL разрешён только `https://` с запретом `localhost` / приватных IP.

---

## 3. Клиентский API для ботов и `tgcloud` (`/v1/*`)

**Авторизация:** заголовок `Authorization: Bearer tgck_live_<secret>`.
Ключ однозначно привязан к одному `project_id`. При неверном/отозванном ключе — `401 UNAUTHORIZED`.
Если проект находится в статусе `invalid_token` или `paused`, все создающие запросы (`POST /v1/jobs`, `PUT /v1/crons/:name`, `POST /v1/broadcasts`) возвращают `409 PROJECT_NOT_ACTIVE`.
На `/v1/*` действуют rate-limits по `apiKey`: `60 req/min` на `POST /v1/jobs`, `5 req/min` на `POST /v1/broadcasts`, `120 req/min` на чтение (`GET`).

### 3.1. Служебный Healthcheck
- **`GET /health`** (без авторизации)
  - `200 OK`: `{ "status": "ok", "db": "ok", "queue": "ok", "uptimeSec": 1234 }`
  - `503 Service Unavailable`: если БД или `pg-boss` недоступны.

### 3.2. Отложенные задачи и таймеры (`/v1/jobs`)

- **`POST /v1/jobs`** — создать отложенную задачу
  - Request:
    ```json
    {
      "chatId": "123456789",
      "method": "sendMessage",
      "payload": {
        "text": "Время на ответ в квизе вышло!",
        "parse_mode": "HTML"
      },
      "delaySeconds": 300,
      "idempotencyKey": "quiz_timeout_user123_q5"
    }
    ```
    *(Задаётся ровно одно из `runAt` (ISO-8601) или `delaySeconds` (int `0..31536000`). Если `delaySeconds: 0` — ставится в очередь немедленно.)*
  - `201 Created`:
    ```json
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "status": "scheduled",
      "runAt": "2026-12-08T09:05:00.000Z",
      "idempotencyKey": "quiz_timeout_user123_q5",
      "deduplicated": false
    }
    ```
  - `200 OK` (при повторной отправке того же `idempotencyKey`): возвращает уже существующую задачу с `"deduplicated": true`.
  - `429 Too Many Requests`: превышена месячная квота Cloud-аккаунта (`QUOTA_EXCEEDED`).

- **`GET /v1/jobs`** — список задач проекта
  - Query: `?status=scheduled&limit=50&cursor=...`
  - `200 OK`: `{ "items": [...], "nextCursor": "..." }`

- **`GET /v1/jobs/:id`** — статус конкретной задачи
  - `200 OK`: полная карточка задачи (включая `attempts`, `telegramMessageId`, `lastErrorCode`, `lastErrorMessage`).
  - `404 Not Found`.

- **`DELETE /v1/jobs/:id`** — отменить ещё не отправленную задачу
  - `200 OK`: `{ "id": "...", "status": "cancelled" }` (в том числе идемпотентно, если задача уже была `cancelled`).
  - `409 Conflict`: задача уже выполняется (`processing`) или в завершённом терминальном статусе (`sent`, `blocked`, `failed_permanent`) и не может быть отменена.

### 3.3. Cron-расписания (`/v1/crons`)

- **`PUT /v1/crons/:name`** — создать или обновить cron-правило по читаемому имени (`[a-zA-Z0-9_-]{2,64}`)
  - Request:
    ```json
    {
      "cron": "0 9 * * 1-5",
      "timezone": "Europe/Moscow",
      "chatId": "-1001234567890",
      "method": "sendMessage",
      "payload": { "text": "Доброе утро! Пора на дейли." },
      "enabled": true
    }
    ```
  - `200 OK` / `201 Created`: сохранённая карточка cron-правила + `nextRunAt`.
  - `400 Bad Request`: невалидное cron-выражение или IANA timezone.

- **`GET /v1/crons`** — список всех активных/приостановленных cron-правил проекта.
- **`PATCH /v1/crons/:name`** — поставить на паузу или возобновить (`{ "enabled": false }`).
- **`DELETE /v1/crons/:name`** — удалить cron-правило (мягкое удаление + снятие расписания в `pg-boss`).

### 3.4. Безопасные массовые рассылки (`/v1/broadcasts`)

- **`POST /v1/broadcasts`** — запустить массовую рассылку
  - Request:
    ```json
    {
      "name": "December promo",
      "chatIds": ["111", "222", "333"],
      "method": "copyMessage",
      "payload": {
        "from_chat_id": "-100999888777",
        "message_id": 42
      },
      "skipBlocked": true,
      "idempotencyKey": "promo_2026_12_08"
    }
    ```
    *(Лимит `chatIds`: от 1 до 50 000 элементов, дубли автоматически удаляются. Разрешены только 4 метода: `sendMessage`, `sendPhoto`, `sendDocument`, `copyMessage`.)*
  - `201 Created`:
    ```json
    {
      "id": "...",
      "status": "pending",
      "totalCount": 2,
      "skippedBlockedCount": 1,
      "deduplicated": false
    }
    ```
    *(Если все `chatIds` были пропущены как `blocked`, возвращается `201 Created` с `"totalCount": 0, "status": "completed"`.)*
  - `200 OK`: при повторной отправке того же `idempotencyKey` (`"deduplicated": true`).
  - `429 Too Many Requests`: не хватает остатка месячной квоты Cloud на `totalCount` (`QUOTA_EXCEEDED`).

- **`GET /v1/broadcasts`** — список рассылок проекта (`?limit=20&cursor=...`).
- **`GET /v1/broadcasts/:id`** — прогресс и статистика рассылки (`status`, `totalCount`, `sentCount`, `blockedCount`, `failedCount`, `startedAt`, `finishedAt`).
- **`POST /v1/broadcasts/:id/cancel`** — остановить активную рассылку (уже отправленные не отменяются, оставшиеся `pending` не уйдут; неиспользованная квота возвращается).

### 3.5. Заблокировавшие пользователи (`/v1/blocked-chats`)

- **`GET /v1/blocked-chats`** — список `chat_id`, вернувших `403 Forbidden`
  - Query: `?since=2026-12-01T00:00:00Z&limit=500&cursor=...`
  - `200 OK`: `{ "items": [{ "chatId": "111", "reason": "Forbidden: bot was blocked by the user", "blockedAt": "..." }], "nextCursor": null }`
  - *(Позволяет боту на `tgcloud` периодически синхронизировать «мёртвые души» со своей SQLite-базой через `sdk/fetch`.)*
- **`DELETE /v1/blocked-chats/:chatId`** — снять пометку блокировки (например, когда пользователь снова нажал `/start` в боте). Возвращает `200 OK` идемпотентно.

---

## 4. API Веб-дашборда (`/api/dashboard/*`)

**Авторизация:** HttpOnly cookie `tgck_session` + заголовок `X-Requested-With: tgcloud-kit` (и проверка `Origin`) на все `POST/PATCH/DELETE`.
- `GET /api/dashboard/config` — возвращает `{ "authMode": "single" | "multi", "allowRegistration": boolean }`.
- `POST /api/dashboard/auth/register` *(только в `multi` при `ALLOW_REGISTRATION=true`)* — регистрация по `email` + `password` (мин. 8 символов).
- `POST /api/dashboard/auth/login` — вход (`{ email, password }` в `multi` или `{ secret }` в `single`).
- `POST /api/dashboard/auth/logout` — сброс сессии.
- `GET /api/dashboard/me` — профиль текущего пользователя и остаток месячной квоты (`monthlyLimit`, `monthlyUsed`).
- `GET /api/dashboard/projects` — список проектов (токены **только в маскированном виде** `123456***:AAH***`).
- `POST /api/dashboard/projects` — создать проект `{ name, botToken }` (сервер валидирует `botToken` через `getMe` → шифрует → возвращает проект + **однократно** сгенерированный `apiKey`).
- `PATCH /api/dashboard/projects/:id` — обновить имя, токен или `rateLimitPerSec` (1..28). При передаче нового `botToken` сервер обязан проверить его через `getMe` и при успехе перевести `status` из `invalid_token` обратно в `active`.
- `DELETE /api/dashboard/projects/:id` — удалить проект и отменить его активные задачи/cron.
- `GET /api/dashboard/projects/:id/keys` — список активных API-ключей проекта (`id`, `name`, `keyPrefix`, `lastUsedAt`, `createdAt`).
- `POST /api/dashboard/projects/:id/keys` — выпустить новый `apiKey` (возвращается однократно).
- `DELETE /api/dashboard/projects/:id/keys/:keyId` — отозвать API-ключ.
- `GET /api/dashboard/projects/:id/jobs` / `DELETE .../jobs/:jobId`
- `GET /api/dashboard/projects/:id/crons` / `PATCH .../crons/:name` / `DELETE .../crons/:name`
- `GET /api/dashboard/projects/:id/broadcasts` / `POST .../broadcasts/:bId/cancel`
- `GET /api/dashboard/projects/:id/blocked-chats.csv` — скачать CSV-файл заблокировавших пользователей.

---

## 5. Контракт клиентского модуля `tgcloud/lib/tgcloud-kit.js` (zero-npm)

Файл копируется в `tgcloud/lib/tgcloud-kit.js` без единой внешней зависимости (использует только `import { fetch } from 'sdk/fetch'`).

```js
import { createKit } from 'lib/tgcloud-kit';

const kit = createKit({
  baseUrl: 'https://kit.example.com',
  apiKey: 'tgck_live_...',
});

// Внутри tgcloud/handlers/message.js первый аргумент — message
// 1. Отложенный таймер
const job = await kit.schedule({
  chatId: message.chat.id,
  delaySeconds: 300,
  method: 'sendMessage',
  payload: { text: 'Напоминание через 5 минут!' },
  idempotencyKey: `remind_${message.chat.id}_step1`,
});

// 2. Отмена таймера
await kit.cancelJob(job.id);

// 3. Cron-расписание
await kit.upsertCron('morning-digest', {
  cron: '0 9 * * *',
  timezone: 'Europe/Moscow',
  chatId: message.chat.id,
  method: 'sendMessage',
  payload: { text: 'Утренний чек-ин!' },
});

// 4. Безопасная рассылка
await kit.broadcast({
  name: 'Release v2',
  chatIds: ['111', '222', '333'],
  method: 'copyMessage',
  payload: { from_chat_id: '-100123456', message_id: 10 },
  idempotencyKey: 'release_v2',
});

// 5. Получение и снятие блокировок
const { items } = await kit.getBlockedChats({ since: '2026-12-01T00:00:00Z' });
await kit.unblockChat(message.chat.id);
```

> **Примечание для `tgcloud`:** в рантайме `tgcloud` нет `.env`-файлов, поэтому `baseUrl` и `apiKey` хранятся либо в локальном модуле `tgcloud/lib/config.js`, либо в служебной таблице `sdk/db`. Клиент `client/tgcloud-kit.js` использует только `sdk/fetch` (подтверждённый Web Fetch-совместимый API из `core.telegram.org/bots/serverless`).
