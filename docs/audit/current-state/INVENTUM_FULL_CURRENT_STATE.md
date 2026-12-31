# BluePrint WMS — полный отчёт о текущем состоянии

Самодостаточный документ для архитектора без доступа к репозиторию. Дата: 2026-12-15. Метод: статическое чтение рабочей копии `D:/work_another/BluePrint`, сверка с документацией, запуск `tsc` и unit-тестов. Код, БД и конфигурация не изменялись. Выводы помечены как подтверждённые (П) или предположения (Пр).

**Оговорка о названии.** В запросе продукт назван INVENTUM, сайт — target-site. В репозитории строки INVENTUM нет (единственный плейсхолдер `inventum.example` в `landing-BluePrint/.env.example`). Сайт target-site по поиску — архитектурное бюро, не WMS. Аудит относится к BluePrint WMS (корень репозитория, README «BluePrint WMS»).

---

## 1. Что представляет собой продукт

Серверный каркас WMS (складской учёт, адресное хранение, приёмка, отбор, отгрузка, задания, аналитика) с веб-панелью, лендингом и незакоммиченным Android-клиентом.

- Модульный монолит NestJS 10 + TypeORM + PostgreSQL 16 + Redis 7 (Redis — только throttler). П
- 13 сущностей TypeORM, 21 миграция (014–021 не отслеживаются git), ~75 HTTP-маршрутов в 12 контроллерах. П
- Веб: Next.js 14.2.29, 17 страниц в dashboard, TanStack Query, Zustand. П
- Лендинг: Next.js 16.5.1, приём заявок в файлы `data/leads/`. П
- Android: Jetpack Compose, 24 Kotlin-файла (~4.8 тыс. строк), не в git, не собирался. П

Объём кода: backend ~16.9 тыс. строк TS (без спеков), web ~11.5 тыс., Android ~4.8 тыс. Kotlin. П

## 2. Что реально работает (подтверждено кодом)

- Вход по email/паролю (bcrypt cost 12), вход по PIN (bcrypt), JWT + refresh с ротацией и отзывом сессий (`user_sessions`). П
- Склады, зоны, ячейки, массовое создание ячеек. П
- Товары: CRUD, sku, штрихкод, единица (enum), пороги минимума. П
- Остатки и движения (`applyStockMove`): блокировки `FOR UPDATE`, проверка доступного остатка, серийных номеров, активности ячеек, слияние позиций. П
- Корректировка (`adjust`) с `expectedQuantity` как версией; повтор не пишет вторую проводку (PG-тест заявлен). П
- Приёмка через заказ приёмки: строка → размещение (`applyReceipt`, `applyPlace`). П
- Резерв при подтверждении заказа (`applyConfirm`, `order_reservations`). П
- Задания: создание, назначение, auto-assign, claim через `FOR UPDATE SKIP LOCKED`, start/complete/fail/cancel. П
- Sync: ledger идемпотентности (`opId`, `body_hash`), в одной транзакции с эффектом. П (по коду)
- Аналитика-ядро (SQL-агрегации, KPI склада). П
- Алгоритмы: ABC/XYZ, Hungarian, Holt–Winters, guillotine packer, workload. П (unit-тесты)
- Health (`/health/live`, `/ready`), метрики Prometheus (собственный сервис). П
- Лендинг: валидация, лимит 5 запросов в 60 секунд, эксклюзивная запись файла. П

## 3. Что заявлено, но не работает или не подтверждено

- **Отбор (picking) и отгрузка с проведением** — код есть, таблиц `order_picks` и `order_shipments` в миграциях нет. На миграционной БД падают. П
- **Отгрузка без проведения** — `POST /orders/:id/ship` без `commandId` меняет статус на SHIPPED и не списывает остаток; `mark-picked` переводит в PICKED без отбора. П
- **События задач и эффекты** — `task_events`, `task_effects` используются, миграций нет. П
- **Применение плана размещения** — `slotting_applications` без миграции; UI-страница рекомендаций показывает константу бэктеста на 2 выборках. П
- **Интеграции** (`/integrations`) — витрина без серверного API. П
- **Offline в web** — библиотека есть, рабочие экраны не подключены. П
- **Android offline** — нет; только SharedPreferences для токенов. П
- **Web тесты** — `npm test` не запускается (ошибка типов в `jest.config.ts`). П
- **Прежние цифры тестов** (web 76, backend 125) в документации не совпадают с текущим прогоном. П

## 4. Подтверждённые проверки (запущены в этом аудите)

| Проверка | Результат |
| :--- | :--- |
| Backend `tsc --noEmit` | exit 0 |
| Backend `jest --runInBand` | 32 suites passed, 9 skipped; 205 passed, 23 skipped (PG-спеки без `RUN_STOCK_PG`) |
| Web `tsc --noEmit` | exit 0 |
| Web `jest` | не запускается (ошибка конфигурации TS2345; с transpile-only — ошибка tsconfig `module`) |
| Landing `tsc --noEmit` | exit 0 |
| Landing и web `next build`, `next lint` | не запускались |
| PG-спеки, e2e backend | не запускались (нет тестовой БД) |
| Android Gradle-сборка и тесты | не запускались |

## 5. Архитектура

```mermaid
flowchart LR
  WEB[Web Next.js 14] -->|JWT, REST /api/v1| API[NestJS API]
  AND[Android Compose] -->|JWT / PIN| API
  API -->|FOR UPDATE, транзакции| PG[(PostgreSQL 16)]
  API --> RD[(Redis 7 — throttler)]
  API --> EB[EventEmitter in-process]
  API --> OUT[(domain_outbox)]
  API -.-> WS[Socket.IO]
  LND[Landing Next 16] --> FS[(data/leads JSON)]
```

Модули backend: `auth`, `warehouse`, `inventory`, `orders`, `tasks`, `employees`, `analytics`, `optimization`, `sync`. Инфраструктура: database, event-bus, redis, websocket, metrics. Слои внутри модуля: domain, application, infrastructure, interface. Часть логики — SQL-функции в `application/services`, принимающие `sql` (`stock-move.ts`, `receive-stock.ts`, `fulfill-stock.ts`, `order-commands.ts`, `task-lifecycle.ts`).

Развёртывание: `docker-compose.yml` (api, postgres, redis); `Dockerfile` на `node:20-alpine` (при engines 22.14.0 и CI Node 22.14.0 — расхождение); `k8s/` (2 реплики, probes на `/api/health/live` и `/api/health/ready`, Prometheus `/api/metrics`); лендинг — PM2 (`ecosystem.config.js`). CI: `.github/workflows/ci.yml` с джобом `backend-e2e` (PG 16, Redis 7, `migration:run`, `test:e2e`).

## 6. Backend: сущности и правила

- Контроллеры: auth (4 маршрута), users (1), employees (6), warehouses (8), inventory (9), orders (17), tasks (13), optimization (≈7), analytics (6), sync (2), health (3), metrics (1). П
- Защита: `@UseGuards(AuthGuard('jwt'), RolesGuard)` на контроллерах; глобального guard нет (только ThrottlerGuard). Health и metrics открыты намеренно. П
- Роли: SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER, WORKER, ANALYST. П
- Движение `TRANSFER` требует исходную ячейку; `ADJUSTMENT` через move запрещён; типы `INBOUND`, `OUTBOUND`, `TRANSFER`, `ADJUSTMENT`, `RETURN`, `DAMAGED`. П
- Статусы заказа: DRAFT → CONFIRMED → IN_PICKING → PICKED → IN_PACKING → PACKED → SHIPPED → DELIVERED → RETURNED; CANCELLED из нетерминальных. П
- Типы заказа: INBOUND, OUTBOUND, TRANSFER, RETURN. П
- Типы задач: PICK, PACK, RECEIVE, PUT_AWAY, TRANSFER, COUNT, INSPECT, REPLENISH и др. П
- Ошибки: `AppException` (422/409), `HttpExceptionFilter`, `TransformInterceptor` для `{items, nextCursor}`. П
- Фоновых задач нет (нет cron, очередей). Очистка sync-ledger (`purgeExpiredLedger`, 90 дней) не запускается автоматически. П

## 7. База данных

Таблицы миграций: `tenants`, `users`, `warehouses`, `zones`, `cells`, `products`, `inventory_items`, `batches`, `inventory_movements`, `orders`, `order_items`, `tasks`, `sync_operations`, `user_sessions`, `order_reservations`, `inbound_receipts`, `domain_outbox`, `employee_warehouses`, `employee_shifts`, `admin_actions`. П

Используются кодом, но без миграций: `order_picks`, `order_shipments`, `task_events`, `task_effects`, `slotting_applications`. П

Ключевые ограничения: `quantity >= 0`, `reserved_quantity >= 0`, `reserved <= quantity`; `inventory_items.cell_id` nullable; `orders.warehouse_id` NOT NULL; уникальность серийного номера по tenant; составные FK `(tenant_id, id)` (015). П

Нет таблиц: подписки, тарифы (кроме enum), счета, платежи, feature flags, палеты, контрагенты, документы инвентаризации, стеллажи (есть поля ячейки). П

Legacy: `users.refresh_token_hash` рядом с `user_sessions`; `batches` и поля партии в остатках. П

Нет RLS: изоляция только в приложении. П

## 8. Web-фронтенд

Страницы: login; dashboard; analytics; analytics/recommendations (константа бэктеста, не API); inventory; inventory/products (CSV через papaparse); inventory/audit (adjust); receiving (мастер приёмки через заказ); orders; orders/[id]; orders/[id]/picking; tasks; tasks/my; warehouses; warehouses/[id]; employees; integrations (витрина, нет API); settings (заглушка). П

API-пути сверены с контроллерами; несоответствия: `/integrations`, `/receiving` (страница есть, маршрута нет), `/analytics/recommendations` (без API). П

Токены в `localStorage` (`shared/lib/storage.ts`) и persist в Zustand. П

Сборка и lint не запускались; `tsc` проходит. П

## 9. Android

Исходники на диске: `api/` (OkHttp, ApiContract), `data/` (сессия, сканер, задания), `scanner/` (ТСД-адаптеры), `ui/` (логин, задания, выполнение, быстрый скан). Маршруты: auth (login, mobile-pin, refresh, logout), tasks (my, get, claim, start, complete, fail), inventory/scan. П

Не покрыто: приёмка, заказы, отбор, перемещение, инвентаризация, создание товара, sync, аналитика. Локальной БД и очереди нет. П

Противоречие: README и `PROJECT_AUDIT.md` утверждают, что Android — только документы. Код не в git. П

## 10. Безопасность

Хорошо: bcrypt-12; секреты JWT обязательны и ≥32 символов (Joi); refresh-ротация с отзывом; CORS production-проверка; seed-policy запрещает демо в production; составные FK и CHECK; `ValidationPipe` с whitelist-подобной валидацией DTO; лендинг с TOTP для админ-просмотра и защитой от приватных webhook-адресов. П

Блокировка аккаунта после 5 неудачных попыток на 15 минут есть для пароля и PIN; helmet подключён; на лендинге CSP. Риски: IP-лимиты не проверены отдельно; `/metrics` без защиты; WORKER может списывать через `move` OUTBOUND; токены в localStorage; нет резервного копирования в репозитории; нет экспорта и удаления организации. П

## 11. Бизнес-процессы: что можно сделать сейчас

| Сценарий | Статус |
| :--- | :--- |
| Регистрация организации | нет (только сид/bootstrap) |
| Создание склада, зоны, ячеек | да, 3–6 действий |
| Создание товара | да, 3 действия (sku, name) |
| Импорт товаров | CSV в web; Excel нет; серверная часть не проверена |
| Начальные остатки / поступление | да, но через заказ приёмки: 8–12 действий |
| Поиск и остатки | да; сканирование штрихкода |
| Списание | да, `move` OUTBOUND или `adjust` |
| Перемещение | да, TRANSFER с блокировками |
| Выдача / продажа с отбором и отгрузкой | не работает на миграционной БД; отгрузка обходима |
| Инвентаризация | да, `adjust` по строкам; документа нет |
| Отчёты | аналитика на API и web; экспорта нет |
| Приглашение сотрудника | нет; админ создаёт учётку |
| Экспорт данных | нет |

Оценка «от регистрации до первой операции с товаром» (для пилота с готовой организацией): около 15 действий и 5 экранов. Время не измерялось.

## 12. Готовность для микробизнеса и складов (экспертные оценки)

- A. ИП, одна полка, 30 SKU: **40/100**. Ядро работает; приёмка через заказ и избыточные экраны мешают.
- B. Автосервис, 3 сотрудника, 300–500 позиций: **35/100**. Нет выдачи как документа.
- C. Магазин, 1000 позиций: **25/100**. Продажа/отгрузка не работает на миграциях; нет импорта.
- D. Производство: **20/100**. Нет BOM и производственных заказов.
- E. Профессиональный склад: **35/100**. Нет палет и волн; отбор/отгрузка на миграциях; ТСД без offline.

Оценки — экспертные, не измерения.

## 13. Адаптивность (MICRO / BUSINESS / WMS) — гипотеза

Уже позволяет: единое ядро и одна БД; nullable `cell_id`; один API; аддитивные миграции; возможность переходов без потери данных при сохранении данных в тех же таблицах.

Мешает: обязательный заказ для приёмки и выдачи; NOT NULL склад у заказа; отсутствие конфигурации режима (`settings` не читаются); обход статусов; неработающие отбор и отгрузка.

Простые сценарии можно выразить конфигурацией только частично: видимость, виртуальная ячейка по умолчанию, скрытие шагов. Приход без заказа, выдача без отбора и лимиты тарифа требуют новой логики.

## 14. Аналитика и «ИИ»

Работает (с тестами): ABC/XYZ, Hungarian-размещение, Holt–Winters, упаковка, трудозатраты, KPI склада. Не подключено к продуктовым экранам; применение плана опирается на таблицу без миграции. Демо: `/analytics/recommendations` показывает константу MAE 2.5 на двух точках. Не реализовано: прогноз спроса по продажам, экономический эффект, ML. Полезное микробизнесу без больших данных: правило «остаток ≤ точка заказа», список низкого остатка, расход за период по OUTBOUND.

## 15. Сопоставление с сайтом

Сайт target-site по поиску — архитектурное бюро. Заявлений о складских функциях не найдено. Сопоставление невозможно до уточнения правильного URL продукта. Внутренние расхождения: README (Android, тесты, Next 14), `PROJECT_AUDIT.md` (A07 и тестовые числа), три названия в репозитории (BluePrint, Склад-Софт, inventum.example / wms-platform.ru).

## 16. Технический долг (сводка)

P0: обход отгрузки; таблицы без миграций; незакоммиченный код (106 файлов).
P1: web-тесты не запускаются; legacy refresh-hash; Node 20 в Dockerfile vs 22; токены в localStorage; Android не в git; тесты на ручной схеме.
P2: лимиты тарифа; SQL-логика без репозиториев; модули читают таблицы друг друга; EventEmitter без брокера; нет фоновых задач; заглушки UI; три названия продукта; генераторы и `.docx` в корне; `.claire` и `.claude/worktrees` с копиями кода.

Полный список: `15_TECHNICAL_DEBT.md`.

## 17. Блокеры до пилота

1. Закрыть обход отгрузки и отбора (`POST /orders/:id/ship` без commandId, `mark-picked`).
2. Добавить миграции для `order_picks`, `order_shipments`, `task_events`, `task_effects`, `slotting_applications`; проверить на чистой PG.
3. Зафиксировать код в git (106 файлов), проверить сборку из чистого клона.
4. Починить запуск web-тестов и CI-джоб web.
5. Ограничить списание для WORKER.
6. Прогнать backend e2e и PG-спеки на стенде.

После пилота: проверка лимитов по IP; защита `/metrics`; HttpOnly-токены; резервное копирование и restore; экспорт и удаление организации; тарифы и лимиты.

## 18. Ответы на итоговые вопросы

1. **Что такое продукт сегодня.** Серверный каркас WMS с рабочими движениями остатков и заданиями, веб-панелью, лендингом и незакоммиченным Android. Не готов к клиентам из-за обхода отгрузки и миграционных пробелов.
2. **Что реально работает.** Остатки и перемещения, приёмка через заказ, резерв, задания с claim без гонки, sync-ledger, роли и аутентификация, склады и ячейки, товары, аналитика-ядро.
3. **Что только заявлено.** Отбор и отгрузка с проведением; события задач; применение размещения; интеграции; offline в web и на Android; тесты web; «ИИ»-рекомендации.
4. **Готовность к клиентам.** Не готов. Пилот возможен после блокеров раздела 17.
5. **Может ли ИП.** Частично: ядро учёта работает, но процесс приёмки и интерфейс рассчитаны на склад.
6. **Что мешает минимальным местам хранения.** Обязательный заказ для приёмки и выдачи; NOT NULL склад у заказа; отсутствие конфигурации режима; избыточные экраны.
7. **Зависимость от классической WMS-модели.** Высокая в процессах приёмки, отбора, отгрузки и заданий; низкая в схеме остатков (ячейка nullable).
8. **Упрощённые сценарии без глобального рефакторинга.** Да для части: видимость, виртуальная ячейка по умолчанию, правило остатков. Нет для прихода без заказа и выдачи без отбора — там нужна новая операция.
9. **Что сохранить.** Транзакционное ядро остатков и `FOR UPDATE`; `applyStockMove`, `applyReceipt`, `applyClaim`; идемпотентность sync; составные FK; роли и tenant-фильтры; алгоритмы оптимизации с тестами; health и метрики; лендинг.
10. **Что переработать.** Единый путь статусов заказа; миграции; модель тарифов; web-тесты; Android (в git, сборка, offline); токены; защита логина; `/metrics`.
11. **Общая архитектура для микро и складов.** Возможна: единое ядро и БД, один API. Требуется конфигурация режима и новый тип приёмки без заказа.
12. **Риски расширения аудитории.** Нарушение целостности остатков при обходах; утечка между tenant без RLS; потеря данных без backup; ложные ожидания от документов.
13. **Критичные проблемы до пилотов.** См. раздел 17.
14. **Трёхмесячный бесплатный период.** Не поддерживается: нет подписок, срока, блокировки и trial. Реализуемо после добавления сущностей подписки и проверки лимитов.
15. **Неизвестное и почему.** Работа PG-спеков и e2e (нет стенда); сборка и lint web/landing; сборка Android; реальная производительность; резервное копирование (не описано); содержимое сайта target-site (бюро, не продукт); схема `order_reservations` и `inbound_receipts` построчно; поведение на двух репликах (outbox); точное число маршрутов (оценка ≈75).

## 19. Где лежит каждый раздел

`00_EXECUTIVE_SUMMARY.md`, `01_PROJECT_STRUCTURE.md`, `02_SYSTEM_ARCHITECTURE.md`, `03_BACKEND_AUDIT.md`, `04_DATABASE_AUDIT.md`, `05_WEB_FRONTEND_AUDIT.md`, `06_MOBILE_AUDIT.md`, `07_SAAS_ARCHITECTURE.md`, `08_FEATURE_MATRIX.md`, `09_BUSINESS_PROCESSES.md`, `10_MICRO_BUSINESS_READINESS.md`, `11_ADAPTIVE_ARCHITECTURE_ANALYSIS.md`, `12_AI_AND_ANALYTICS.md`, `13_SECURITY_AND_PRODUCTION_READINESS.md`, `14_WEBSITE_PRODUCT_COMPARISON.md`, `15_TECHNICAL_DEBT.md`, `16_BLOCKERS_AND_RISKS.md`. Этот документ объединяет их содержание.
