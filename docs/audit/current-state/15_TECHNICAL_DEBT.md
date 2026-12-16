# 15. Технический долг

Приоритет: P0 — ломает учёт или безопасность; P1 — мешает пилоту; P2 — рост затрат.

| # | Долг | Где | Приоритет | Последствие |
| :-- | :--- | :--- | :--- | :--- |
| 1 | Обход складского проведения через generic `transitionStatus` | `backend/src/modules/orders/application/services/orders.service.ts` (~237–321); `orders.controller.ts` (`ship`, `mark-picked`, `mark-packed`, `deliver`) | P0 | статус без списания |
| 2 | Таблицы без миграций: `order_picks`, `order_shipments`, `task_events`, `task_effects`, `slotting_applications` | `migrations/` не содержит DDL; DDL только в `*.pg.spec.ts` | P0 | отбор, отгрузка, события падают на миграционной БД |
| 3 | Незакоммиченный код (106 файлов, миграции 014–021) | `git status` | P0 | HEAD не воспроизводит систему |
| 4 | Тесты на собственной схеме вместо миграций | `*.pg.spec.ts` (ручной `CREATE TABLE`) | P1 | «зелёные» тесты не доказывают миграции |
| 5 | Web Jest не компилируется | `web-BluePrint/jest.config.ts`, tsconfig | P1 | регрессии не ловятся, CI web падает |
| 6 | Legacy `users.refresh_token_hash` рядом с `user_sessions` | `user.entity.ts:48`, `user.repository.ts:62` | P1 | два механизма refresh |
| 7 | Дублирование «партии»: `batches` и поля `lot_number` в остатках | миграции 008, 007, 016 | P2 | неясный источник истины |
| 8 | Лимиты тарифа хранятся, не проверяются | `tenants.max_users`, `max_warehouses` | P2 | тариф не работает |
| 9 | Бизнес-логика в SQL-функциях с `sql` вместо репозиториев | `stock-move.ts`, `fulfill-stock.ts`, `order-commands.ts`, `task-lifecycle.ts` | P2 | сложнее менять, но транзакционно надёжно |
| 10 | Модули читают таблицы друг друга напрямую | `analytics.service.ts`, `optimization/*` | P2 | жёсткая связность |
| 11 | Внутрипроцессный EventEmitter вместо брокера | `event-bus.service.ts` | P2 | потеря событий без outbox-читателя |
| 12 | Нет фоновых задач; purge sync-ledger не запускается | `sync-ledger.ts:161` | P2 | рост таблиц |
| 13 | Версии Node: Dockerfile 20, engines/CI 22 | `backend/Dockerfile` | P1 | расхождение сборок |
| 14 | Версии Next: web 14, landing 16 | `package.json` | P2 | разные поддержки |
| 15 | Тестовые числа в документах устарели | `README.md`, `docs/PROJECT_AUDIT.md` | P2 | доверие к документам |
| 16 | Файл `docs/SECURITY_REVIEW_2026-12-14.md` на диске, но не в git | `README.md` ссылается на него | P2 | ссылка работает только локально |
| 17 | Заглушки в UI: `/settings`, `/integrations`, `/analytics/recommendations` | `web/src/app/(dashboard)/` | P2 | обещания без функций |
| 18 | Токены в localStorage | `shared/lib/storage.ts` | P1 | XSS-риск |
| 19 | Глобального guard нет | `app.module.ts` | P2 | риск при новых контроллерах |
| 20 | Android не в git, не собирается проверкой, без offline | `android-BluePrint/` | P1 | нет доставки ТСД-клиента |
| 21 | Три названия продукта в репозитории | README, landing `.env.example`, `ecosystem.config.js` | P2 | путаница в продукте |
| 22 | Файлы-генераторы документов в корне | `create_*.js`, `bizplan_*.js`, `*.docx` | P2 | засорение репозитория |
| 23 | `node_modules` в корне без пользы | корень | P2 | путаница зависимостей |
| 24 | Вложенные `.claude/worktrees` с копиями кода | `backend-BluePrint/.claire`, `web-BluePrint/.claude/worktrees` | P2 | дублирование поиска и сборки |
| 25 | Неполный разбор колонок `order_reservations` и `inbound_receipts` (миграции 017, 018 с `IF NOT EXISTS`) | миграции 017, 018 | P2 | схему этих таблиц нужно выверить отдельно |

## Наблюдение по составу

Самый крупный долг — не архитектурный, а процессный: код существует, но не зафиксирован в git и не проходит миграционный путь. Пока это не решено, любые оценки «реализовано» условны.
