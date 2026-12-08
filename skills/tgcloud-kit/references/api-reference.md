# tgcloud-kit REST API Reference (`/v1/*`)

All `/v1/*` endpoints require header:
`Authorization: Bearer tgck_live_<your_key>`
and `Content-Type: application/json` for POST/PUT/PATCH bodies.

---

## Supported Telegram Bot API Methods

- **Jobs (`/v1/jobs`) and Crons (`/v1/crons/:name`) — 6 methods:**
  1. `sendMessage` — `{ text, parse_mode?, disable_notification?, link_preview_options?, reply_markup? }`
  2. `sendPhoto` — `{ photo (file_id or public https:// URL), caption?, parse_mode?, disable_notification?, reply_markup? }`
  3. `sendDocument` — `{ document (file_id or public https:// URL), caption?, parse_mode?, disable_notification?, reply_markup? }`
  4. `copyMessage` — `{ from_chat_id, message_id, caption?, parse_mode?, disable_notification?, reply_markup? }`
  5. `editMessageText` — `{ message_id, text, parse_mode?, link_preview_options?, reply_markup? }`
  6. `deleteMessage` — `{ message_id }`

- **Broadcasts (`/v1/broadcasts`) — 4 methods only:**
  `sendMessage`, `sendPhoto`, `sendDocument`, `copyMessage`.

Note: `chat_id` is passed at the top level as `chatId` (string or integer, e.g. `"876388100"` or `"-1001234567890"`), NOT inside `payload`.

---

## Endpoints

### Delayed Jobs
- `POST /v1/jobs` — Create delayed job (`201 Created`, or `200 OK` with `deduplicated: true` on matching `idempotencyKey`).
  - Body: `{ chatId, method, payload, delaySeconds? (0..31536000) OR runAt? (ISO-8601), idempotencyKey? }` (provide **exactly one** of `delaySeconds` or `runAt`).
- `GET /v1/jobs?status=&limit=50&cursor=` — Keyset-paginated job list.
  - Statuses: `scheduled`, `queued`, `processing`, `sent`, `failed_retryable`, `failed_permanent`, `blocked`, `cancelled`.
- `GET /v1/jobs/:id` — Single job details (`telegramMessageId`, `attempts`, `lastErrorCode`, `executedAt`).
- `DELETE /v1/jobs/:id` — Cancel a `scheduled`/`queued`/`failed_retryable` job and refund quota.

### Cron Schedules
- `PUT /v1/crons/:name` — Upsert named cron (`name` matches `^[a-zA-Z0-9_-]{2,64}$`).
  - Body: `{ cron (5-field POSIX), timezone (IANA, default "UTC"), chatId, method, payload, enabled? (default true) }`.
- `GET /v1/crons` — List active and paused cron rules with computed `nextRunAt`.
- `PATCH /v1/crons/:name` — Pause/resume: `{ enabled: boolean }`.
- `DELETE /v1/crons/:name` — Soft-delete and unschedule cron rule.

### Safe Broadcasts
- `POST /v1/broadcasts` — Start broadcast (`chatIds`: 1..50,000 IDs).
  - Body: `{ name?, chatIds, method, payload, skipBlocked? (default true), idempotencyKey? }`.
  - Returns `{ id, status, totalCount, skippedBlockedCount, deduplicated }`.
- `GET /v1/broadcasts?limit=20&cursor=` — Keyset-paginated broadcast list.
- `GET /v1/broadcasts/:id` — Campaign progress (`totalCount`, `sentCount`, `blockedCount`, `failedCount`, `skippedBlockedCount`).
- `POST /v1/broadcasts/:id/cancel` — Stop `pending`/`running` broadcast and refund unused quota.

### Blocked Chats (`403 Forbidden`)
- `GET /v1/blocked-chats?since=&limit=500&cursor=` — Paginated list of chats that blocked the bot.
- `DELETE /v1/blocked-chats/:chatId` — Remove chat from blocked list (call on `/start`).

---

## Standard Error Format

```json
{
  "error": {
    "code": "VALIDATION_ERROR | UNAUTHORIZED | NOT_FOUND | CONFLICT | PROJECT_NOT_ACTIVE | QUOTA_EXCEEDED | RATE_LIMITED | INTERNAL_ERROR",
    "message": "Human-readable description",
    "details": {}
  }
}
```
