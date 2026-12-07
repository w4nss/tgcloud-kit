# tgcloud-kit — Пошаговое руководство пользователя (Русский)

> **[English Guide](./GUIDE.md)** | **Русское руководство** | [Главная README (RU)](../README.ru.md)

Максимально понятная пошаговая инструкция с нуля: от создания бота в `@BotFather` до первого отложенного напоминания, Cron-расписания, безопасной рассылки и установки на свой сервер.

---

## 1. Зачем нужен `tgcloud-kit` (простыми словами)

В Telegram действует общее правило: чтобы бот мог написать пользователю, человек должен **один раз** нажать **Запустить (`/start`)**.
А дальше начинается разница:

- **Обычный бот на `tgcloud.ai` (без `tgcloud-kit`):** бот «спит» и просыпается на 1 секунду только в момент, когда пользователь сам ему написал. Он не может сам проснуться через 2 часа с напоминанием, не может писать каждое утро в 09:00 и не может безопасно разослать сообщение 10 000 подписчикам (скрипт убьёт по таймауту или Telegram заблокирует ошибкой `429 Too Many Requests`).
- **С `tgcloud-kit`:** за ту секунду, пока бот проснулся, он одной строчкой передаёт задачу в `tgcloud-kit` (*«напиши этому пользователю через 2 часа»*, *«шли каждый день в 09:00»* или *«разошли этим 10 000 людям»*). Дальше бот спит, а `tgcloud-kit` надёжно хранит задачу в PostgreSQL (`pg-boss`) и сам доставляет сообщения в нужное время со строгим соблюдением всех лимитов Telegram.

---

## 2. Быстрый старт через бесплатную Public Beta (за 2 минуты, без сервера)

### Шаг 1. Получите `BOT_TOKEN` у `@BotFather`
1. Откройте [@BotFather](https://t.me/BotFather) в Telegram.
2. Если бот **уже создан**: отправьте `/token` и выберите нужного бота.
   Если нужен **новый бот**: отправьте `/newbot`, введите имя бота и username, который обязательно заканчивается на `bot` (например, `my_reminder_bot`).
3. Скопируйте токен вида `1234567890:AAH...`.

> Никому не показывайте `BOT_TOKEN`. На сервере `tgcloud-kit` он шифруется алгоритмом **AES-256-GCM** и никогда не попадает в ответы API и логи.

### Шаг 2. Зарегистрируйтесь в дашборде
1. Откройте **https://kit.31.58.181.124.sslip.io:8443/** *(сверху справа есть переключатель языка `EN | RU`)*.
2. Перейдите на вкладку **«Регистрация»**, введите Email и пароль (минимум 8 символов) и нажмите **«Создать аккаунт»**.
3. В Public Beta вы сразу получаете **25 000 сообщений/мес бесплатно** (без привязки карты).

### Шаг 3. Подключите бота и сохраните API-ключ
1. Нажмите **«Подключить бота»** (или **«Подключить первого бота»**).
2. Заполните поля:
   - **Название проекта:** любое понятное имя (например, `Бот-напоминалка`).
   - **BOT_TOKEN от @BotFather:** вставьте скопированный токен.
   - **Лимит скорости отправки:** оставьте `25` msg/s (безопасный стандарт Telegram).
3. Нажмите **«Создать проект»** — сервер сразу проверит токен через Telegram `getMe`.
4. **Скопируйте ключ `tgck_live_...`** из появившегося окна и сохраните его в надёжном месте — он показывается **ровно один раз** (в базе хранится только его SHA-256 хэш).

### Шаг 4. Отправьте первое тестовое напоминание через 10 секунд
1. Откройте своего бота в Telegram и нажмите **Запустить** (`/start`), чтобы разрешить ему писать вам.
2. Узнайте свой числовой `chatId` (например, напишите боту [@userinfobot](https://t.me/userinfobot)).
3. Выполните команду в терминале (подставьте `ВАШ_API_KEY` и `ВАШ_CHAT_ID`):

```bash
curl -X POST https://kit.31.58.181.124.sslip.io:8443/v1/jobs \
  -H "Authorization: Bearer ВАШ_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "chatId": "ВАШ_CHAT_ID",
    "delaySeconds": 10,
    "method": "sendMessage",
    "payload": { "text": "Привет от tgcloud-kit! Это сообщение пришло само через 10 секунд." },
    "idempotencyKey": "first-test-1"
  }'
```

Подождите 10 секунд — сообщение придёт в Telegram само, а в дашборде на вкладке **«Задачи и Cron»** появится зелёный статус **`sent`**.

---

## 3. Подключение к боту на `tgcloud.ai` (0 npm-зависимостей)

1. Скопируйте один файл [`client/tgcloud-kit.js`](../client/tgcloud-kit.js) в ваш проект `tgcloud` по пути `tgcloud/lib/tgcloud-kit.js`.
   Он использует **только** встроенный `sdk/fetch` — никаких npm-пакетов, `fs`, `Buffer` и `node:crypto`.
2. Подключите клиент в любом `tgcloud/handlers/*.js` или `tgcloud/endpoints/*.js`:

```js
import { api } from 'sdk';
import { createKit } from 'lib/tgcloud-kit';

const kit = createKit({
  baseUrl: 'https://kit.31.58.181.124.sslip.io:8443', // или ваш домен
  apiKey: 'tgck_live_ВАШ_КЛЮЧ',
});
```

### А. Отложенный таймер (`kit.schedule`)
```js
const job = await kit.schedule({
  chatId: message.chat.id,
  delaySeconds: 7200, // 2 часа (либо передайте точную дату ISO: runAt: '2026-12-31T20:00:00Z')
  method: 'sendMessage',
  payload: {
    text: 'Напоминание: вебинар начнётся через 10 минут!',
    parse_mode: 'HTML',
  },
  idempotencyKey: `webinar_${message.chat.id}_20261231`,
});

// Если нужно отменить до отправки:
await kit.cancelJob(job.id);
```

### Б. Регулярное расписание Cron (`kit.upsertCron`)
```js
await kit.upsertCron('morning_digest', {
  cron: '0 9 * * *',         // Каждый день в 09:00
  timezone: 'Europe/Moscow', // Любая IANA-таймзона
  chatId: '-1001234567890',  // Личка, группа или канал
  method: 'sendMessage',
  payload: { text: 'Доброе утро! Ежедневная сводка готова.' },
});

// Поставить на паузу или удалить:
await kit.setCronEnabled('morning_digest', false);
await kit.deleteCron('morning_digest');
```

### В. Безопасная рассылка (`kit.broadcast`)
До **50 000 получателей** в одной кампании (методы `sendMessage`, `sendPhoto`, `sendDocument`, `copyMessage`):

```js
const campaign = await kit.broadcast({
  name: 'Анонс обновления',
  chatIds: ['111111', '222222', '333333'],
  method: 'copyMessage',
  payload: { from_chat_id: '-100999888777', message_id: 42 },
  skipBlocked: true, // Автоматически пропустит тех, кто уже заблокировал бота (403)
  idempotencyKey: 'release_dec_2026',
});

// Прогресс можно смотреть в дашборде («Рассылки и логи») или через API:
const status = await kit.getBroadcast(campaign.id);
// Остановить рассылку и вернуть квоту за неотправленные:
await kit.cancelBroadcast(campaign.id);
```

### Г. Снятие блокировки при возврате пользователя (`/start`)
Если человек заблокировал бота (`403 Forbidden`), `tgcloud-kit` заносит его в `blocked_chats` и больше не тратит на него запросы. Когда человек вернётся и снова нажмёт `/start`, снимите флаг одной строчкой:

```js
await kit.unblockChat(message.chat.id);
```

Весь список заблокировавших можно в любой момент скачать файлом из дашборда (**«Рассылки и логи» → «Скачать blocked_chats.csv»**) или забрать через `kit.getBlockedChats()`.

Полный готовый пример бота с командами `/start`, `/remind`, `/cancel`, `/daily`, `/broadcast` лежит в [`examples/tgcloud-demo/`](../examples/tgcloud-demo/).

---

## 4. Установка на свой VPS (Self-Hosted, без лимитов, MIT)

### Вариант А. Чистый VPS с авто-HTTPS (Caddy на портах 80/443)
1. Направьте DNS `A`-запись вашего домена (например, `kit.yourdomain.com`) на IP-адрес VPS.
2. На сервере (Ubuntu/Debian с установленным Docker) выполните:
```bash
git clone https://github.com/w4nss/tgcloud-kit.git
cd tgcloud-kit
cp .env.example .env

# Сгенерируйте 3 случайных секрета:
openssl rand -hex 32   # -> ENCRYPTION_MASTER_KEY (ровно 64 hex-символа)
openssl rand -hex 16   # -> POSTGRES_PASSWORD (только буквы и цифры)
openssl rand -hex 16   # -> ADMIN_SECRET (пароль входа в дашборд в режиме single)
```
3. Откройте `.env` (`nano .env`), укажите `DOMAIN=kit.yourdomain.com`, `APP_ORIGIN=https://kit.yourdomain.com` и 3 сгенерированных секрета.
4. Запустите:
```bash
docker compose up -d --build
docker compose logs -f app
```
Миграции базы применятся автоматически. Откройте `https://kit.yourdomain.com/` и войдите по `ADMIN_SECRET`.

### Вариант Б. На VPS уже работают другие сайты (Nginx Proxy Manager / Traefik / Xray)
Если порты `80` или `443` уже заняты, используйте [`docker-compose.proxy.yml`](../docker-compose.proxy.yml) — он не запускает Caddy, не занимает порты хоста и подключает `tgcloud_kit_app:3000` в вашу общую Docker-сеть:
```bash
# В .env укажите:
#   APP_ORIGIN=https://ваш-домен
#   PROXY_NETWORK=proxy-network
docker compose -f docker-compose.proxy.yml up -d --build
```
Затем в Nginx Proxy Manager направьте домен на `http://tgcloud_kit_app:3000` (и задайте `client_max_body_size 6m;` для крупных рассылок).

### Режимы работы: `single` и `multi`
- `AUTH_MODE=single` — личный self-hosted (вход по `ADMIN_SECRET`, без лимитов сообщений).
- `AUTH_MODE=multi` — публичное облако (регистрация пользователей по Email/паролю, рубильник `ALLOW_REGISTRATION=true|false` и лимит `FREE_MONTHLY_LIMIT=25000`).

---

## 5. Частые вопросы (FAQ)

- **Что будет, если я перевыпущу `BOT_TOKEN` в `@BotFather` (ошибка `401 Unauthorized`)?**
  `tgcloud-kit` автоматически переведёт проект в статус `invalid_token`, остановит активные рассылки и вернёт квоту за неотправленные сообщения. В дашборде нажмите кнопку **«Токен»** на карточке бота, вставьте новый токен — после проверки `getMe` бот сам вернётся в `active`.
- **Таймеры не пропадут при перезагрузке сервера?**
  Нет. Все задачи и рассылки хранятся в PostgreSQL (`pg-boss`), а при старте контейнера прерванные задачи автоматически восстанавливаются.
- **Можно ли использовать с обычными ботами на Python (`aiogram`), Node.js (`grammY`/`Telegraf`) или Go?**
  Да! `/v1/*` — это обычный REST JSON API с полной Swagger-документацией по адресу `/docs`. Подойдёт любой язык, умеющий слать HTTP `POST` с заголовком `Authorization: Bearer tgck_live_...`.
- **Как сделать бэкап базы данных?**
  ```bash
  docker compose exec -T postgres pg_dump -U tgcloud tgcloud_kit | gzip > backup_$(date +%F).sql.gz
  ```

---

## Нужна помощь или нужен больший лимит в Public Beta?

- Telegram: **[@w4nss](https://t.me/w4nss)**
- Баги и идеи: **[GitHub Issues](https://github.com/w4nss/tgcloud-kit/issues)**
