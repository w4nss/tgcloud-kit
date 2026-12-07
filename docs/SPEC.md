# tgcloud-kit — Спецификация MVP (SPEC.md)

## 1. Миссия и позиционирование
**`tgcloud-kit`** — open-source (Open Core) набор недостающей инфраструктуры для разработчиков ботов и Mini Apps на **Telegram Serverless (`tgcloud.ai`)** и стандартном Telegram Bot API.

- **Модель распространения (Гибрид Open Core):**
  - **Self-Hosted (MIT):** запуск за 2 минуты на любом VPS в 1 команду (`docker compose up -d`), полная прозрачность кода, токены ботов не покидают сервер пользователя (`AUTH_MODE=single`).
  - **Managed Cloud:** развёрнут на нашем VPS для разработчиков и вайбкодеров, у которых нет своего сервера (`AUTH_MODE=multi`, бесплатный стартовый лимит + Pro-тарифы в будущем).
- **Модуль 1 (текущий MVP):** **Scheduler & Safe Broadcaster** — отложенные таймеры, cron-расписания, надёжные очереди и безопасные массовые рассылки (с соблюдением лимитов Telegram) + чистый веб-дашборд + однофайловый zero-npm клиент `tgcloud/lib/tgcloud-kit.js`.
- **Модуль 2 (Roadmap после валидации Модуля 1):** **SQLite Admin + 1-Click Backup** для встроенной базы данных `tgcloud`.

---

## 2. Подтверждённые ограничения `tgcloud` (декабрь 2026)
Проверено по официальной документации `https://core.telegram.org/bots/serverless`:
1. **Нет входящих публичных HTTP-роутов:** `tgcloud/endpoints/*.js` принимают только запросы от авторизованного пользователя из Mini App (без валидной `initData` платформа отвечает `401` до запуска кода). Вызвать код внутри `tgcloud` внешним Cron-запросом **невозможно**.
2. **Нет встроенных `cron`, таймеров и фоновых очередей.**
3. **Разрешены исходящие HTTP-запросы:** из `handlers/` и `endpoints/` можно вызывать внешний сервер через `import { fetch } from 'sdk/fetch'` (лимит ответа — 30 МБ).
4. **Ограничения рантайма `tgcloud`:** только чистый JS, **нет сторонних `npm`-пакетов**, нет `fs`, нет `Buffer` (только `Uint8Array`), нет `sdk/crypto`.

**Архитектурное следствие:**
`tgcloud`-бот отправляет задачи на сервер `tgcloud-kit` через `sdk/fetch` (HTTPS + Bearer API Key). Сервер `tgcloud-kit` сохраняет их в PostgreSQL (`pg-boss`) и в нужное время сам доставляет сообщения пользователям через официальный `https://api.telegram.org/bot<TOKEN>/<method>`, соблюдая лимиты и ведя логи доставки.

> **Честное ограничение (фиксируем в README):** `tgcloud-kit` не может напрямую изменять SQLite-базу внутри `tgcloud` по расписанию, но закрывает 90% практических задач (таймеры, напоминания, таймауты квизов, регулярные уведомления, безопасные рассылки) и отдаёт список заблокировавших бота пользователей (`GET /v1/blocked-chats`), который бот может забирать через `sdk/fetch`.

---

## 3. Утверждённый стек и целевой VPS

### Целевой сервер (Managed Cloud)
- **Провайдер / локация:** HostVDS, Амстердам (минимальный пинг до европейских DC Telegram).
- **Ресурсы:** 1 vCPU, 4 GB RAM, 30 GB SSD.
- **Требование к Self-Hosted:** стабильная работа даже на минимальном VPS (1 vCPU, 1 GB RAM).

### Технологический стек
| Слой | Выбор | Зачем |
| :--- | :--- | :--- |
| **Язык** | TypeScript (`strict: true`) + zero-npm JS для клиента `tgcloud` | Единый язык везде, минимальное число галлюцинаций при вайбкодинге |
| **Бэкенд** | Node.js 22 LTS + Fastify + Zod + `@fastify/swagger` | Быстро, строгие контракты API, готовый Swagger UI для ручной проверки |
| **БД и ORM** | PostgreSQL 16 + Drizzle ORM | ACID-надёжность, синтаксис схем близок к `sdk/db` в `tgcloud` |
| **Очереди и Cron** | `pg-boss` поверх PostgreSQL | Без Redis; `startAfter`, `cron`, `retryBackoff`, `singletonKey`, восстановление после ребута |
| **Rate-Limiter TG** | Изолированный модуль `TelegramDispatcher` | Макс. 25 msg/s на бота, 1 msg/s на личный чат, 20 msg/min на группу, уважение `429 retry_after` |
| **Веб-дашборд** | React + Vite + Tailwind CSS + shadcn/ui | Билдится в статику и раздаётся прямо из Fastify (без отдельного контейнера) |
| **Деплой** | Docker Compose: `caddy` + `app` + `postgres` | Авто-HTTPS в 4 строки, запуск в 1 команду |
| **Тесты** | Vitest + мок Telegram API | Автоматическая проверка `429`, `403`, дублей и отсутствия утечки токенов |

---

## 4. Функциональные границы: IN MVP vs OUT OF MVP

### Входит в MVP (делаем сейчас)
1. **Два режима авторизации дашборда (`AUTH_MODE`):**
   - `single` (Self-Hosted по умолчанию): вход по одному `ADMIN_SECRET` из `.env` (минимум 16 символов, fail-fast при старте).
   - `multi` (Managed Cloud): регистрация и вход по Email + паролю (хэш `scrypt`, HttpOnly cookie, без внешнего SMTP) + рубильник `ALLOW_REGISTRATION=true|false` в `.env`.
2. **Управление проектами (ботами):**
   - Добавление бота по `BOT_TOKEN` (сервер сразу проверяет его через `getMe`, сохраняет `@username`, шифрует токен AES-256-GCM и больше никогда не показывает его целиком).
   - Выпуск / перевыпуск клиентского `API_KEY` (`tgck_live_...`, показывается один раз).
   - Просмотр сгенерированного сниппета подключения для `tgcloud/lib/tgcloud-kit.js`.
3. **Топ-6 методов Telegram Bot API:**
   - Для `jobs` и `crons`: `sendMessage`, `sendPhoto`, `sendDocument`, `copyMessage`, `editMessageText`, `deleteMessage`.
   - Для массовых `broadcasts`: строго 4 метода (`sendMessage`, `sendPhoto`, `sendDocument`, `copyMessage`) — редактирование/удаление в массовой рассылке запрещено.
   - *(Для `sendPhoto` и `sendDocument` принимаются `file_id` Telegram или публичный HTTPS URL; `http://` и локальные адреса запрещены.)*
4. **Три вида фоновых задач:**
   - **Отложенные задачи / таймеры (`jobs`):** запуск в указанный `runAt` или через `delaySeconds`, отмена по `id`, защита от дублей по `idempotencyKey`.
   - **Cron-расписания (`crons`):** создание/обновление по имени (`upsert`), стандартный 5-полевой cron + `timezone` (по умолчанию `UTC`), пауза/возобновление, удаление.
   - **Безопасные массовые рассылки (`broadcasts`):** передача списка `chatIds` (до 50 000 за кампанию), автоматический пропуск ранее заблокировавших бота (`skipBlocked: true`), прогресс в реальном времени, кнопка отмены, экспорт `blocked` в CSV.
5. **Клиент для `tgcloud`:** один самодостаточный файл `client/tgcloud-kit.js` (~90 строк, zero-npm) + пример простого `tgcloud`-бота в `examples/tgcloud-demo/`.
6. **UI-дашборд (4 чистых экрана):**
   - Вход / Регистрация;
   - Проекты (боты, статус токена, API-ключи, быстрый старт);
   - Задачи и Cron (фильтры по статусам, отмена таймеров, пауза cron, просмотр ошибок);
   - Рассылки и Логи (прогресс-бар, счётчики `sent / blocked / failed`, выгрузка `blocked_chats.csv`).
7. **Мягкие квоты для Cloud-режима (`AUTH_MODE=multi`):** настраиваемый месячный лимит отправок на аккаунт через `.env` (`FREE_MONTHLY_LIMIT=5000`), учитываемый в отдельной таблице `monthly_usage`. При создании рассылки квота резервируется заранее; при отмене неизрасходованный остаток возвращается.
8. **Политика очистки старых данных (Retention):** встроенная ежедневная задача удаляет строки `broadcast_recipients` и завершённые `scheduled_jobs` старше `RETENTION_DAYS=30`, сохраняя итоговые счётчики кампаний в `broadcasts` (защита 30 GB SSD на VPS).

### Жёстко НЕ входит в MVP (откладываем в v2)
- Платёжный шлюз, биллинг, подписки, Stripe/ЮKassa (в MVP лимит расширяется вручную по запросу).
- Командный доступ, роли, инвайты в проекты.
- Загрузка бинарных файлов/картинок на наш VPS (используем `file_id` или `copyMessage` из чернового канала).
- Визуальный WYSIWYG-редактор сообщений и шаблоны с переменными `{{first_name}}`.
- Исходящие вебхуки о завершении рассылки.
- Модуль «Админка + бэкап SQLite для `tgcloud`» (делается отдельным этапом после релиза Модуля 1).

---

## 5. Логическая модель данных (PostgreSQL / Drizzle — 10 таблиц)

1. **`users`** *(используется в `multi`, в `single` создаётся системная запись)*:
   `id (uuid PK)`, `email (unique)`, `password_hash`, `monthly_limit (int)`, `created_at`.
2. **`sessions`**:
   `id (uuid PK)`, `user_id (FK -> users)`, `token_hash (unique)`, `expires_at`, `created_at`.
3. **`monthly_usage`** *(атомарный учёт квоты Cloud по месяцам)*:
   `user_id (FK -> users)`, `year_month (text, формат YYYY-MM)`, `used_count (int default 0)`, `updated_at`.
   - *Первичный ключ:* `(user_id, year_month)`.
4. **`projects`** *(1 проект = 1 Telegram-бот)*:
   `id (uuid PK)`, `user_id (FK -> users)`, `name`, `telegram_bot_id (bigint)`, `bot_username`, `bot_token_encrypted`, `bot_token_iv`, `bot_token_tag`, `bot_token_masked`, `status (active | invalid_token | paused)`, `rate_limit_per_sec (int default 25)`, `created_at`, `updated_at`.
5. **`api_keys`**:
   `id (uuid PK)`, `project_id (FK -> projects)`, `name`, `key_prefix`, `key_hash (unique)`, `last_used_at`, `revoked_at`, `created_at`.
6. **`scheduled_jobs`** *(отложенные задачи и конкретные запуски)*:
   `id (uuid PK)`, `project_id (FK -> projects)`, `pgboss_job_id (text nullable)`, `source (timer | cron)`, `cron_rule_id (uuid nullable FK)`, `idempotency_key (text nullable)`, `method (enum 6 methods)`, `chat_id (text)`, `payload (jsonb)`, `run_at (timestamptz)`, `status (enum)`, `attempts (int default 0)`, `last_error_code (int nullable)`, `last_error_message (text nullable)`, `telegram_message_id (bigint nullable)`, `executed_at (timestamptz nullable)`, `created_at`, `updated_at`.
   - *Уникальный индекс:* `UNIQUE (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL`.
7. **`cron_rules`**:
   `id (uuid PK)`, `project_id (FK -> projects)`, `name (text)`, `cron_expression (text)`, `timezone (text default 'UTC')`, `method (enum)`, `chat_id (text)`, `payload (jsonb)`, `status (active | paused | deleted)`, `last_triggered_at (timestamptz nullable)`, `created_at`, `updated_at`.
   - *Уникальный индекс:* `UNIQUE (project_id, name) WHERE status != 'deleted'`.
   - *Важно для `pg-boss` v10+:* все очереди создаются явно через `boss.createQueue(...)`, а ключ расписания в `pg-boss` обязан строиться по **`cron_rule.id` (UUID)**, никогда не по пользовательскому `name` (чтобы исключить перезапись между проектами).
8. **`broadcasts`**:
   `id (uuid PK)`, `project_id (FK -> projects)`, `idempotency_key (text nullable)`, `name (text nullable)`, `method (enum 4 broadcast methods)`, `payload (jsonb)`, `status (pending | running | completed | completed_with_errors | cancelled | failed)`, `total_count (int)`, `skipped_blocked_count (int)`, `sent_count (int)`, `blocked_count (int)`, `failed_count (int)`, `reserved_quota (int default 0)`, `started_at`, `finished_at`, `created_at`.
   - *Уникальный индекс:* `UNIQUE (project_id, idempotency_key) WHERE idempotency_key IS NOT NULL`.
9. **`broadcast_recipients`**:
   `id (bigserial PK)`, `broadcast_id (FK -> broadcasts)`, `chat_id (text)`, `status (pending | processing | sent | retry_wait | blocked | failed)`, `attempts (int default 0)`, `next_retry_at (timestamptz nullable)`, `error_code (int nullable)`, `error_message (text nullable)`, `telegram_message_id (bigint nullable)`, `updated_at`.
   - *Индексы:* `UNIQUE (broadcast_id, chat_id)`, `(broadcast_id, status, next_retry_at)`.
10. **`blocked_chats`**:
   `project_id (FK -> projects)`, `chat_id (text)`, `reason (text)`, `blocked_at (timestamptz)`.
   - *Первичный ключ:* `(project_id, chat_id)`.

---

## 6. План поэтапной сборки (6 слоёв с контролем ворот)
После каждого слоя обязателен прогон: `npm run typecheck && npm run test && npm run build`.

1. **Слой 1 — Фундамент и безопасность:** структура монорепозитория, конфиг `env` (Zod), PostgreSQL + Drizzle миграции, модуль шифрования `AES-256-GCM`, хеширование API-ключей и паролей, unit-тесты криптографии и утечки логов.
2. **Слой 2 — Ядро доставки (`TelegramDispatcher` + `pg-boss`):** исполнение таймеров, cron и рассылок, лимиты `25 msg/s` на бота и `1 msg/s` на чат, обработка `429 retry_after`, `403 -> blocked_chats`, `401 -> invalid_token` + автотесты на «злом» мок-сервере Telegram API.
3. **Слой 3 — Клиентский API (`/v1/*`) + Swagger:** все ручки с Zod-валидацией 6 методов Bot API, идемпотентность, лимиты Cloud, интеграционные тесты.
4. **Слой 4 — Клиент `tgcloud/lib/tgcloud-kit.js` + пример бота:** самодостаточный zero-npm файл и пошаговый пример в `examples/tgcloud-demo/`.
5. **Слой 5 — Веб-дашборд (React + Tailwind + shadcn/ui):** все 4 экрана, работа в режимах `single` и `multi`, экспорт `blocked_chats.csv`.
6. **Слой 6 — Docker Compose + Caddy + Security Audit:** production-сборка, проверка переживания `docker compose restart app` посреди рассылки, независимый аудит безопасности и деплой на HostVDS Амстердам.
