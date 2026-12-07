# tgcloud-kit — Статусная модель и обработка ошибок (STATE_MACHINE.md)

Этот документ описывает все допустимые состояния сущностей, разрешённые переходы, правила классификации ответов Telegram Bot API и поведение системы при падении/перезапуске VPS.

---

## 1. Статусная машина: Отложенная задача (`scheduled_jobs`)

```text
                ┌───────────────┐
                │   scheduled   │  (создана, ждёт run_at в pg-boss)
                └───────┬───────┘
                   ┌────┴────────────┐
         (отмена)  ▼                 ▼ (наступило run_at)
           ┌───────────┐      ┌────────────┐
           │ cancelled │      │   queued   │  (готова к взятию воркером)
           └───────────┘      └─────┬──────┘
                                    │ (воркер забрал)
                                    ▼
                             ┌────────────┐
              ┌──────────────┤ processing ├──────────────┐
              │              └─────┬──────┘              │
      (200 OK)│         ┌──────────┴──────────┐          │(403 Forbidden)
              ▼         ▼                     ▼          ▼
         ┌────────┐ ┌──────────────────┐ ┌──────────────────┐ ┌─────────┐
         │  sent  │ │ failed_retryable │ │ failed_permanent │ │ blocked │
         └────────┘ └────────┬─────────┘ └──────────────────┘ └─────────┘
                             │ (после backoff / retry_after)
                             └──────────▶ обратно в queued
```

### Таблица допустимых переходов `scheduled_jobs`
| Из статуса | В статус | Триггер / условие |
| :--- | :--- | :--- |
| `scheduled` | `cancelled` | Пользователь вызвал `DELETE /v1/jobs/:id` или кнопку «Отменить» в UI (атомарный `UPDATE` в БД + попытка `boss.cancel`) |
| `scheduled` | `queued` | Воркер получил задачу по наступлению `run_at` |
| `queued` | `processing` | Воркер атомарно захватил задачу (`UPDATE scheduled_jobs SET status = 'processing' WHERE id = $1 AND status IN ('scheduled', 'queued') RETURNING *`) — защита от гонки с `DELETE` |
| `queued` | `cancelled` | Отмена успела прийти до фактического начала отправки |
| `processing` | `sent` | Telegram Bot API вернул `200 OK` (`ok: true`) |
| `processing` | `failed_retryable` | Telegram вернул `429` или `5xx` или сетевой таймаут, и лимит попыток не исчерпан |
| `processing` | `blocked` | Telegram вернул `403` (бот заблокирован/удалён из чата/пользователь деактивирован) |
| `processing` | `failed_permanent` | Telegram вернул `400` / `401` ИЛИ исчерпаны все попытки ретрая |
| `failed_retryable` | `queued` | Истёк `retry_after` (для `429`) или экспоненциальный backoff (для `5xx`) |

> **Запрещённые переходы:** из терминальных статусов (`sent`, `blocked`, `failed_permanent`, `cancelled`) задача **никогда** не возвращается в работу.

---

## 2. Статусная машина: Cron-правило (`cron_rules`)

```text
  [создано] ──▶ active ◀──▶ paused
                  │            │
                  └─────┬──────┘
                        ▼
                     deleted
```

### Защита от двойного срабатывания и изоляция Cron
- **Изоляция имён в `pg-boss`:** расписание в `pg-boss` регистрируется строго по уникальному ключу **`cron_rule.id` (UUID)** (никогда не по пользовательскому `name`), а очереди создаются явно при старте через `boss.createQueue(...)`.
- При каждом срабатывании cron-расписания в момент `T` (округлённый до минуты в UTC, например `2026-12-08T09:00Z`):
  1. Если `cron_rule.status !== 'active'` или `project.status !== 'active'`, воркер немедленно пропускает тик.
  2. Формируется детерминированный ключ: `idempotency_key = "cron:" + cron_rule.id + ":" + slot_iso`.
  3. Если в `AUTH_MODE=multi` исчерпана месячная квота пользователя (`monthly_usage`), создаётся запись в `scheduled_jobs` сразу в статусе `failed_permanent` с `last_error_code = 429`, `last_error_message = 'QUOTA_EXCEEDED'` — само `cron_rule` остаётся `active` (сработает в следующем месяце или после расширения квоты).
  4. Иначе создаётся запись в `scheduled_jobs` с `source = 'cron'` и этим `idempotency_key`. Если запись уже существует (`UNIQUE (project_id, idempotency_key)`), дубль **молча игнорируется**.

---

## 3. Статусная машина: Рассылка (`broadcasts` и `broadcast_recipients`)

### Кампания (`broadcasts`)
```text
pending ──▶ running ──┬──▶ completed              (failed_count == 0)
   │           │      ├──▶ completed_with_errors  (sent/blocked > 0 и failed > 0)
   │           │      └──▶ failed                 (фатальная ошибка, например 401 invalid_token)
   └──▶ cancelled ◀───┘                           (ручная остановка пользователем)
```

### Получатель внутри кампании (`broadcast_recipients`)
```text
pending ──▶ processing ──┬──▶ sent
                         ├──▶ blocked     (403 → также пишем в blocked_chats)
                         ├──▶ failed      (400 или исчерпаны попытки)
                         └──▶ retry_wait ──▶ (после next_retry_at) ──▶ processing
```

**Правила рассылки:**
- При создании кампании `chatIds` **дедуплицируются**.
- Если `skipBlocked: true` (по умолчанию), все `chat_id`, уже присутствующие в `blocked_chats` данного проекта, **не вставляются в `broadcast_recipients`**, а сразу увеличивают `skipped_blocked_count`.
- **Крайний кейс `total_count === 0`:** если все переданные `chatIds` были пропущены как заблокированные, кампания создаётся сразу в статусе `completed` (`finished_at = now`), квота не списывается, воркер не запускается.
- **Резерв и возврат квоты (`AUTH_MODE=multi`):** при создании кампании резервируется `total_count` единиц в `monthly_usage` (`reserved_quota = total_count`). Если кампания отменена (`cancelled`) или остановлена по `401` (`failed`), число неотправленных `pending` получателей возвращается обратно в `monthly_usage`.
- Воркер рассылки читает получателей батчами (например, по 50 строк `SELECT ... FOR UPDATE SKIP LOCKED`), прогоняет через `TelegramDispatcher` (лимит `<= 25 msg/s` на бота) и после каждого батча проверяет, не перешла ли кампания в `cancelled` или `projects.status === 'invalid_token'`.

---

## 4. Матрица классификации ответов Telegram Bot API

| HTTP / ошибка | Примеры описаний Telegram | Статус задачи | Повтор (Retry)? | Побочное действие |
| :--- | :--- | :--- | :--- | :--- |
| **`200 OK`** (`ok: true`) | Успешная отправка | `sent` | Нет | Безопасно извлечь `telegram_message_id` (`typeof result === 'object' && result !== null ? result.message_id ?? null : null`, т.к. `deleteMessage` возвращает `true`); **удалить `(project_id, chat_id)` из `blocked_chats`**, если запись была (пользователь разблокировал бота) |
| **`429 Too Many Requests`** | `Too Many Requests: retry after 12` | `failed_retryable` / `retry_wait` | **Да**, ровно через `parameters.retry_after` сек (если поле отсутствует — 5 сек), макс. 10 попыток | Поставить **глобальную паузу для этого `project_id`** в `TelegramDispatcher` до `now + retry_after + 0.5s` |
| **`403 Forbidden`** | `bot was blocked by the user`, `user is deactivated`, `bot was kicked from the group chat` | `blocked` | **Нет** (никогда!) | `UPSERT` в `blocked_chats (project_id, chat_id, reason)` |
| **`400 Bad Request`** | `chat not found`, `can't parse entities`, `message is too long`, `message to edit not found` | `failed_permanent` / `failed` | **Нет** (ошибка данных, ретрай бессмысленен) | Сохранить точный текст ошибки для UI-логов |
| **`401 Unauthorized`** | `Unauthorized` (токен отозван или неверен) | `failed_permanent` | **Нет** | Перевести `projects.status = 'invalid_token'`, остановить активные рассылки этого проекта |
| **`5xx` / Timeout / `ECONNRESET`** | `502 Bad Gateway`, `504`, разрыв сети | `failed_retryable` / `retry_wait` | **Да**, экспоненциальный backoff: `5s → 15s → 45s → 120s → 300s` (макс. 5 попыток), затем `failed_permanent` | Записать в структурированный лог без токена |

---

## 5. Контроль лимитов отправки (`TelegramDispatcher`)

Для каждого `project_id` (то есть каждого бота) поддерживаются независимые лимиты:
1. **Глобальный лимит бота:** не более `project.rate_limit_per_sec` (по умолчанию **25 сообщений/сек**, запас 5 msg/s от официального потолка Telegram 30 msg/s).
2. **Лимит на один личный чат (`chat_id > 0`):** не более **1 сообщения/сек** в один и тот же `chat_id`.
3. **Лимит на группу/супергруппу/канал (`chat_id < 0`):** не более **18 сообщений/мин** в один и тот же `chat_id` (запас от официального потолка 20 msg/min).
4. **Адаптивный тормоз по `429`:** если Telegram всё равно вернул `429 retry_after=N`, диспетчер немедленно замораживает очередь этого бота на `N + 0.5` секунд, чтобы остальные задачи в батче не долбили API впустую.

---

## 6. Поведение при падении или перезапуске VPS (`docker compose restart app`)

1. **При нормальной остановке (`SIGTERM`):** Fastify перестаёт принимать новые запросы, воркеры перестают брать новые задачи, ждут до 10 секунд завершения текущих HTTP-вызовов в Telegram и корректно закрывают соединение с PostgreSQL.
2. **При жёстком падении (`SIGKILL` / отключение питания):**
   - Все `scheduled_jobs` и расписания `pg-boss` сохранены на диске в PostgreSQL volume.
   - При старте `app` выполняется восстановление:
     - Задачи `pg-boss` с истёкшим `expireInSeconds` (60 сек) автоматически возвращаются в очередь.
     - Строки `broadcast_recipients`, зависшие в `processing` дольше 2 минут, переводятся обратно в `pending`, и воркер подхватывает активные кампании `broadcasts.status = 'running'` с того места, где остановился.
   - Строки, уже перешедшие в `sent`, повторно **не отправляются**.

---

## 7. Автоматическая очистка старых данных (Retention)
Раз в сутки внутренняя системная задача `pg-boss` удаляет:
- строки `broadcast_recipients`, принадлежащие завершённым/отменённым кампаниям старше `RETENTION_DAYS` (по умолчанию `30` дней);
- завершённые/отменённые `scheduled_jobs` старше `RETENTION_DAYS`;
- истёкшие `sessions` (`expires_at < now()`).
Агрегированные итоги кампаний в `broadcasts` и `blocked_chats` сохраняются.
