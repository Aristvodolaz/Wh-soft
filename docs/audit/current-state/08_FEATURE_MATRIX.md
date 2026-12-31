# 08. Матрица реализованной функциональности

Статусы: IMPLEMENTED, PARTIAL, MOCK, PLANNED, MISSING, BROKEN, UNKNOWN. Статус выставлен по связке backend ↔ БД ↔ web/mobile и по наличию миграций, а не по наличию класса или страницы. «Тесты» — что реально запущено в этом аудите (tsc, unit) и что только заявлено.

| Функция | Описание | Backend | Web | Mobile | Database | Tests | Статус | Ограничения | Файлы |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| Вход email/пароль, JWT, refresh | bcrypt-12, сессии в `user_sessions`, ротация | есть | `/login` | есть | `users`, `user_sessions` (014) | unit jwt/auth — прошли | IMPLEMENTED (с оговоркой) | блокировка 5 попыток / 15 мин; токены в localStorage | `auth.service.ts`, `jwt.strategy.ts`, `login-form.tsx`, `storage.ts` |
| Вход PIN работника | `mobile-pin`, 4–8 цифр | есть | — | есть | `users.pin_hash` | unit mobile-pin — прошёл | PARTIAL | блокировка 5 попыток / 15 мин; PIN короткий (4–8 цифр) | `auth.service.ts:98`, `mobile-pin.strategy.ts`, `ApiContract.kt` |
| Роли и RBAC | 5 ролей на контроллерах | есть | menu по `use-permissions.ts` | — | `users.role` | e2e не запущен | IMPLEMENTED | глобального guard нет | контроллеры |
| Tenant-изоляция | `tenant_id` в запросах, составные FK | есть | — | — | миграция 015 | unit BP-05 | PARTIAL | без RLS; e2e чужого tenant не выполнен | `*.service.ts`, миграция 015 |
| Регистрация организации | self-service | нет | нет | нет | — | — | MISSING | только сид/bootstrap | `seed.ts`, `db:bootstrap` |
| Приглашение сотрудника | токен-приглашение | нет | нет | нет | — | — | MISSING | админ создаёт учётку | `employees.controller.ts` |
| Управление сотрудниками | создание, роль, профиль, деактивация, склад, смена, PIN | есть | `/employees` | — | `employee_*`, `admin_actions` (021) | PG `employee-admin` — заявлен, не запущен; web 15 тестов — не запустились | PARTIAL | на диске, не в git | `employees.service.ts`, `employees/page.tsx` |
| Склады | CRUD складов | есть | `/warehouses` | — | `warehouses` | unit warehouse | IMPLEMENTED | проверки вместимости не связаны с проведением | `warehouse.service.ts` |
| Зоны и ячейки | зоны, массовое создание ячеек | есть | `/warehouses/[id]` | — | `zones`, `cells` | unit | IMPLEMENTED | стеллаж = поля ячейки | `warehouse.controller.ts` |
| Каталог товаров | CRUD, sku, штрихкод, единица | есть | `/inventory/products` | — | `products` | unit inventory | IMPLEMENTED | нет партий как справочника | `inventory.service.ts` |
| Остатки | просмотр по позиции | есть | `/inventory` | — | `inventory_items` | unit | IMPLEMENTED | — | `inventory.service.ts` |
| Сканирование штрихкода | `GET /inventory/scan` | есть | `barcode-scanner.tsx` | есть | — | unit scan | IMPLEMENTED | — | `inventory.service.ts:200` |
| Перемещение (TRANSFER) | между ячейками с блокировкой | есть | `/inventory` move | через задачу | `inventory_movements` | PG `stock-move` — заявлен, не запущен | IMPLEMENTED (по коду) | — | `stock-move.ts` |
| Списание (OUTBOUND) через move | уменьшение без задания | есть (роль WORKER допущена) | `/inventory` | — | `inventory_movements` | PG | PARTIAL | нет причины и согласования; WORKER может списывать | `stock-move.ts`, `inventory.controller.ts` |
| Корректировка / инвентаризация | `adjust` с `expectedQuantity` | есть | `/inventory/audit` | — | `inventory_movements` | PG `stock-adjust` — заявлен | PARTIAL | нет документа инвентаризации и кнопки «сверено» | `stock-adjust.ts` |
| Приёмка | заказ приёмки → строка → размещение | есть | `/receiving` (мастер) | — | `orders`, `inbound_receipts` (018) | PG `receive-stock` — заявлен | PARTIAL | обязателен заказ; нет ASN/документа прихода без заказа | `receive-stock.ts`, `orders.service.ts` |
| Размещение в ячейку | `place` | есть | мастер приёмки | — | `inventory_items` | PG | PARTIAL | — | `applyPlace` |
| Заказы: создание и правка | строки, статусы | есть | `/orders` | — | `orders`, `order_items` | unit orders | IMPLEMENTED | — | `orders.service.ts` |
| Резервирование при подтверждении | `applyConfirm` | есть | кнопка «confirm» | — | `order_reservations` (017) | PG `order-reserve` — заявлен | PARTIAL | политика FEFO задана в вызове | `order-commands.ts` |
| Отбор (picking) | сканирование, строка `order_picks` | есть | `/orders/[id]/picking` | — | **`order_picks` не создана миграцией** | PG `fulfill-stock` — ручной DDL | BROKEN на миграциях | таблица отсутствует | `order-commands.ts`, `fulfill-stock.ts` |
| Отгрузка с проведением | `shipOrder` с `commandId` | есть | кнопка ship | — | **`order_shipments` не создана** | PG — ручной DDL | BROKEN на миграциях | обход через `POST /ship` без commandId | `fulfill-stock.ts`, `orders.controller.ts:299` |
| Смена статуса заказа (generic) | `transitionStatus` для SHIPPED/PICKED и др. | есть | кнопки | — | `orders.status` | — | BROKEN (обход) | ставит SHIPPED без списания | `orders.service.ts:237–321` |
| Задания | создание, assign, auto-assign, claim, start, complete, fail, cancel | есть | `/tasks`, `/tasks/my` | через `tasks/my` | `tasks` | PG `task-lifecycle` — заявлен, ручной DDL | PARTIAL | `task_events`/`task_effects` не созданы миграцией | `tasks.service.ts`, `task-lifecycle.ts` |
| Claim задачи без гонки | `FOR UPDATE SKIP LOCKED` | есть | — | есть | `tasks` | PG 20 параллельных — заявлен | IMPLEMENTED (по коду) | — | `task-lifecycle.ts:30–45` |
| Политика доступа к задаче | `decideTaskAccess` | есть | — | — | — | unit | IMPLEMENTED (по коду) | — | `task-access.policy.ts` |
| Sync push/pull | ledger идемпотентности | есть | `sync-engine.ts` (не подключён к экранам) | нет | `sync_operations` (013, 019) | PG `sync-ledger` — заявлен | PARTIAL | web и mobile не используют | `sync.service.ts`, `sync-ledger.ts` |
| Offline-очередь (web) | IndexedDB, outbox | — | библиотека | нет | — | jsdom + fake-indexeddb — заявлены, не запускались | PARTIAL / PLANNED в UI | не подключена к экранам | `shared/lib/offline/` |
| Offline на Android | очередь, локальная БД | — | — | нет | — | — | MISSING | только SharedPreferences | `offline_sync.md` |
| Real-time (Socket.IO) | события, auth.token | есть | `use-websocket.ts` | нет | `domain_outbox` (020) | unit socket-token, outbox | PARTIAL | не проверено на двух процессах | `websocket.gateway.ts` |
| Аналитика KPI | дашборд, заказы, остатки, задачи, KPI | есть | `/analytics`, `/dashboard` | — | SQL по таблицам | unit `kpi-stock` | PARTIAL | SKU low stock `qty<>0`; timezone склада не подтверждён | `analytics.service.ts` |
| ABC/XYZ | классификация | есть | не выведено отдельным экраном | — | — | unit `abc-xyz` | PARTIAL | нет UI | `domain/slotting/abc-xyz.ts` |
| Оптимизация размещения (slotting) | Hungarian, план, применение | есть | `/analytics/recommendations` (демо-константа) | — | **`slotting_applications` не создана** | unit `slotting-command` | BROKEN на миграциях; UI MOCK | `slotting-command.ts` |
| Прогноз пополнения (Holt–Winters) | сезонность | есть | — | — | — | unit | PARTIAL | не сопоставлен с реальными данными | `holt-winters.ts` |
| Загрузка транспорта (упаковка) | guillotine packer | есть | — | — | — | unit | PARTIAL | нет UI | `guillotine-packer.ts` |
| Трудозатраты (workforce) | выбор сотрудников в смене | есть | — | — | `employee_shifts` | unit `workload` | PARTIAL | SQL не проверен на PG | `workforce.service.ts` |
| 3D-визуализация склада | — | нет | нет | нет | — | — | MISSING | — | — |
| Интеграции (маркетплейсы, ERP) | подключение | нет | `/integrations` — витрина | нет | нет | — | MOCK (web) / MISSING (backend) | сохранение локальное | `integrations/page.tsx` |
| Экспорт данных клиента | CSV/JSON | нет | нет | нет | — | — | MISSING | экспорт только лидов лендинга | `landing lib/leads.ts` |
| Тарифы, подписки, trial, billing | — | нет | нет | нет | поле `plan` | — | MISSING | `max_*` не проверяются | `tenants` |
| Feature flags | — | нет | нет | нет | — | — | MISSING | — | — |
| Удаление организации | — | нет | нет | нет | — | — | MISSING | — | — |
| Резервное копирование | — | нет | нет | нет | — | — | UNKNOWN | не описано в репозитории; `pg_restore` не проверялся | `docker-compose.yml` |
| Журнал аудита | `admin_actions`, `performed_by` | частично | — | — | `admin_actions` | — | PARTIAL | нет единого журнала | — |
| Лендинг: приём заявок | POST с валидацией, лимит | — | — | — | JSON-файлы `data/leads/` | `lead-intake.test` — заявлен, не запущен | IMPLEMENTED (как файлы) | файлы вместо БД; SMTP не реализован | `landing/app/api/subscribe`, `lib/leads.ts` |
| Лендинг: просмотр заявок | GET с TOTP | — | — | — | файлы | — | PARTIAL | — | `admin-auth.ts` |
| Health / metrics | `/health/*`, `/metrics` | есть | — | — | — | unit health | IMPLEMENTED | `/metrics` без защиты | `health.controller.ts` |
| CI | tsc/eslint/jest/build/e2e | есть | — | — | — | — | PARTIAL | web `npm test` падает; e2e не запускались | `.github/workflows/ci.yml` |

## Что проверено запуском в этом аудите

- Backend `tsc --noEmit`: exit 0.
- Backend `jest --runInBand`: 32 suites passed, 9 skipped; 205 tests passed, 23 skipped.
- Web `tsc --noEmit`: exit 0. Web `jest`: **не запускается** (ошибка конфигурации).
- Landing `tsc --noEmit`: exit 0. Тесты лендинга не запускались.
- PostgreSQL-спеки (`*.pg.spec.ts`), e2e, `next build`, `next lint`, Android-сборка — **не запускались**.

## Сводка статусов

- IMPLEMENTED (с оговорками): аутентификация, склады и ячейки, товары, остатки, перемещение, адресная приёмка через заказ, задания (по коду), аналитика-ядро, health.
- PARTIAL: большинство остальных рабочих функций.
- BROKEN на миграциях: отбор, отгрузка с проведением, события задач, применение размещения.
- MOCK: интеграции (web), рекомендации (web).
- MISSING: регистрация, приглашения, тарифы/подписки/trial, feature flags, экспорт, удаление организации, offline на Android, палеты, контрагенты, документы инвентаризации.
