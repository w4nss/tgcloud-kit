# tgcloud-demo — Пример бота на Telegram Serverless (`tgcloud.ai`) + `tgcloud-kit`

Этот минимальный пример показывает, как добавить отложенные таймеры, cron-расписания и безопасные рассылки в бота на бесплатном `tgcloud` без собственного бэкенда для самого бота.

## Как запустить за 3 минуты

1. Скопируйте `client/tgcloud-kit.js` из корня репозитория в `tgcloud/lib/tgcloud-kit.js`:
   ```bash
   cp ../../client/tgcloud-kit.js tgcloud/lib/tgcloud-kit.js
   ```
2. Откройте дашборд `tgcloud-kit`, добавьте своего бота по `BOT_TOKEN` и скопируйте выданный `API_KEY` (`tgck_live_...`).
3. Пропишите `baseUrl` и `apiKey` в `tgcloud/lib/config.js`.
4. Привяжите бота к `tgcloud` и выложите схему + код:
   ```bash
   npx tgcloud login
   npx tgcloud migrate
   npx tgcloud push
   ```
5. Откройте бота в Telegram и попробуйте команды:
   - `/start` — сохраняет пользователя в `sdk/db` и снимает пометку блокировки (`unblockChat`).
   - `/remind 30 Проверить задачу` — присылает напоминание через 30 секунд.
   - `/cancel <job_id>` — отменяет таймер до срабатывания.
   - `/daily Доброе утро!` — создаёт ежедневное cron-расписание на 09:00 UTC.
   - `/broadcast Привет всем!` — запускает безопасную рассылку по таблице `subscribers` с автопропуском заблокировавших.
