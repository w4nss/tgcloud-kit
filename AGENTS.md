# AGENTS.md — Инструкция для ИИ-агентов в проекте tgcloud-kit

Перед тем как писать или менять любой код в этом репозитории, **обязательно прочитай** 4 документа спецификации:
1. `docs/SPEC.md` — границы MVP, стек, модель данных и 6 слоёв сборки.
2. `docs/STATE_MACHINE.md` — статусные машины, матрица ошибок Telegram API, лимиты и восстановление после рестарта.
3. `docs/API_CONTRACT.md` — точные JSON-контракты `/v1/*`, `/api/dashboard/*` и клиентского модуля `tgcloud/lib/tgcloud-kit.js`.
4. `docs/SECURITY_RULES.md` — обязательные правила безопасности и список автотестов.

## Главные инженерные правила
- **Стек фиксирован:** Node.js 22 LTS + TypeScript (`strict: true`) + Fastify + Zod + PostgreSQL 16 + Drizzle ORM + `pg-boss` + React/Vite/Tailwind. **Не добавляй Redis, сторонние брокеры, микросервисы или лишние фреймворки.**
- **Клиент `client/tgcloud-kit.js` обязан быть 100% zero-npm чистым JS**, использующим только `import { fetch } from 'sdk/fetch'` (без `node:crypto`, `Buffer`, `fs`). Перед написанием Слоя 4 обязательно сверить точную сигнатуру `fetch.body.json` по официальной документации `https://core.telegram.org/bots/serverless`.
- **`pg-boss` v10+:** все очереди создаются явно (`boss.createQueue(...)`), а cron-расписания регистрируются строго по `cron_rule.id` (UUID), никогда не по пользовательскому `name`.
- **Не реализуй функции из раздела «OUT OF MVP»** без явного запроса владельца.
- **Строго соблюдай `SECURITY_RULES.md`:** шифрование `BOT_TOKEN` (AES-256-GCM), санитайзинг логов от токенов, `SHA-256` для API-ключей, строгая изоляция `user_id`/`project_id`.
- **Контроль ворот:** после каждого логического изменения запускай и проверяй зелёный статус:
  `npm run typecheck && npm run test && npm run build`.
