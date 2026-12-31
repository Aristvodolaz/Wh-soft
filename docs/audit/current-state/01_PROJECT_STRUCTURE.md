# 01. Структура проекта

## Корень репозитория

Git-корень: `D:/work_another/BluePrint`, ветка `main`. Отслеживаемых файлов: 357 (HEAD `0505379f`). Неотслеживаемых: 106.

| Каталог | Назначение | Состояние |
| :--- | :--- | :--- |
| `backend-BluePrint/` | API NestJS (TypeScript) | Основной код, ~16.9 тыс. строк без спеков |
| `web-BluePrint/` | Операторская веб-панель Next.js 14 | ~11.5 тыс. строк |
| `landing-BluePrint/` | Лендинг Next.js 16 + приём заявок | Небольшой, рабочий |
| `android-BluePrint/` | Android-клиент Compose | Исходники есть на диске (не закоммичены), сборка не проверялась |
| `docs/` | `PROJECT_AUDIT.md`, `IMPLEMENTATION_TASKS.md` | Внутренние документы проекта |
| `research/`, `output/`, `deck/`, `graphify-out/` | Исследования, выгрузки, презентации, граф | Не часть продукта (по README) |
| `*.docx`, `bizplan_*.js`, `create_*.js/mjs`, `fill_zayavka.py`, `update_*.py`, `russify_*.py` | Генераторы бизнес-планов и заявок, документы | Не часть продукта; `.docx` не являются доказательством функций |
| `node_modules/` в корне | Остаток инструментов генерации документов | Не используется приложениями |
| `.github/workflows/ci.yml` | CI: backend, web, landing, backend-e2e | См. раздел 13 |

## Backend (`backend-BluePrint/src`)

- `app.module.ts`, `bootstrap.ts`, `main.ts`, `load-env.ts`, `config/` (Joi-валидация переменных окружения, `jwt.config.ts`, `database.config.ts`, `redis.config.ts`).
- `modules/` — 9 модулей: `auth`, `warehouse`, `inventory`, `orders`, `tasks`, `employees`, `analytics`, `optimization`, `sync`. Для каждого — `domain/` (сущности), `application/` (сервисы, DTO), `infrastructure/` (репозитории), `interface/` (контроллеры).
- `infrastructure/` — `database` (data-source, миграции, сиды), `event-bus` (внутрипроцессный EventEmitter + `event-outbox.ts`), `redis` (throttler storage, health), `websocket` (Socket.IO gateway), `metrics` (Prometheus text).
- `health/` — `/health/live`, `/health/ready`, `/health`.
- `shared/` — guards, decorators, filters, interceptors, middleware (correlation id), базовые классы доменных сущностей.
- `test/` — 8 e2e-файлов (`*.e2e-spec.ts`), `jest-e2e.json`.
- Спеки: ~41 файл `*.spec.ts`/`*.pg.spec.ts` в `src/`.

## Web (`web-BluePrint/src`)

- `app/` — App Router: 17 страниц в группе `(dashboard)` плюс `(auth)/login`.
- `features/` — API-клиенты и хуки по доменам (`analytics`, `auth`, `inventory`, `orders`, `tasks`, `users`, `warehouses`, `employees`).
- `widgets/` — крупные блоки интерфейса (layout, dashboard, inventory, orders, tasks, warehouse).
- `shared/` — `api/` (axios-клиент и interceptors), `lib/offline/` (IndexedDB/memory store, sync-engine, terminal), `ui/` (~30 компонентов), `hooks/`.
- `entities/` — типы доменных сущностей фронта.

## Landing (`landing-BluePrint`)

`app/` (страница, `api/subscribe`, `robots.ts`, `sitemap.ts`), `lib/` (`leads.ts`, `admin-auth.ts`, `site.ts`), `components/` (lead-form, motion, aisle), `data/` (только `.gitkeep`; заявки пишутся в `data/leads/` при работе), `ecosystem.config.js` (PM2 для `next start`), `DEPLOYMENT.md`.

## Android (`android-BluePrint`)

`app/src/main/java/com/wmsplatform/`: `api/` (ApiContract.kt, WmsClient.kt — OkHttp), `data/` (SessionManager, SessionStore — SharedPreferences с шифрованием токенов, ScanController, TaskWorkflowController), `scanner/` (ScanCodeParser, HardwareScannerAdapters, HardwareScannerReceiver), `ui/` (LoginScreen, TasksScreen, TaskExecutionScreen, QuickScanScreen, CameraScanLauncher, Theme), `MainActivity.kt`. Тесты — 8 файлов в `app/src/test`. Markdown-документы: `mobile_architecture.md`, `offline_sync.md`, `ui_design.md`.

## Документация внутри репозитория

| Файл | Соответствие коду |
| :--- | :--- |
| `README.md` | Частично актуален. Утверждает, что Android «представлен архитектурными документами»; на диске есть приложение. Ссылается на `docs/SECURITY_REVIEW_2026-12-14.md` — файл есть на диске, но не отслеживается git. |
| `docs/PROJECT_AUDIT.md` | Датирован 6 декабря; A07 (отгрузка) и часть A03/A04 описаны как закрытые, но обход в `POST /orders/:id/ship` остаётся. |
| `docs/IMPLEMENTATION_TASKS.md` | Backlog BP-xx; состояние «закрыто» опирается на тесты, часть которых — pg.spec с ручным DDL. |
| `backend-BluePrint/docs/*.md`, `.docx` | Исторические спецификации и roadmap; помечены в README как «намерения». |
| `web-BluePrint/docs/*.md` | Архитектура и гайды web; `README_AI.md` — служебный. |
| `WEBSOCKET_SETUP.md`, `INSTALL_WEBSOCKET.md` | Описание сокетов; включены в README как справочные. |
| `landing-BluePrint/DEPLOYMENT.md` | Инструкция PM2. |

## Ссылки на несуществующие файлы

В `README.md` указан `docs/SECURITY_REVIEW_2026-12-14.md`. Файл существует на диске (неотслеживаемый, 12 КБ, 14 декабря), но в git не добавлен. Его содержание учтено в разделе 13 как заявления авторов обзора, не как результат этого аудита. Запрошенный аудит (`docs/audit/current-state/`) создан этим прогоном.
