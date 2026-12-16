# 03. Аудит backend

Источник: `backend-BluePrint/src`. Проверено чтением кода и запуском `tsc`, unit-тестов (см. раздел 13 и 15). E2E с PostgreSQL не запускались.

## Контроллеры и маршруты (по декораторам)

| Контроллер (файл) | Маршруты | Роли / защита |
| :--- | :--- | :--- |
| `auth/interface/controllers/auth.controller.ts` | `POST /auth/login`, `/auth/refresh`, `/auth/mobile-pin`, `/auth/logout` | login/pin публичные (`@Public`), refresh/logout по JWT refresh |
| `auth/.../users.controller.ts` | `GET /users` | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER, ANALYST |
| `employees/interface/employees.controller.ts` | `POST /employees`, `PATCH /employees/:id/profile`, `PATCH /employees/:id/role`, `POST /employees/:id/deactivate`, `POST /employees/:id/pin`, `POST /employees/:id/shifts` | административные роли |
| `warehouse/.../warehouse.controller.ts` | `GET/POST /warehouses`, `GET/PATCH /warehouses/:id`, `GET/POST /warehouses/:id/zones`, `POST /warehouses/:id/cells/bulk`, `GET /warehouses/:id/zones/:zoneId/cells` | административные роли |
| `inventory/.../inventory.controller.ts` | `GET/POST /inventory/products`, `GET/PATCH /inventory/products/:id`, `GET /inventory`, `GET /inventory/movements`, `GET /inventory/scan`, `POST /inventory/move`, `POST /inventory/adjust` | `move` — включая WORKER; `adjust` — SUPER_ADMIN/WAREHOUSE_ADMIN/MANAGER |
| `orders/.../orders.controller.ts` | 17 маршрутов: список/карточка/создание/правка заказа, строки, `confirm`, `items/:id/receive`, `items/:id/place`, `start-picking`, `picks`, `mark-picked`, `start-packing`, `mark-packed`, `ship`, `deliver`, `cancel` | роль зависит от перехода; `ship`, `deliver` — без WORKER |
| `tasks/.../tasks.controller.ts` | 13 маршрутов: список, `my`, `overdue`, карточка, создание, `assign`, `auto-assign`, `claim`, `start`, `complete`, `fail`, `cancel` | `claim`, `start`, `complete` — включая WORKER |
| `optimization/.../optimization.controller.ts` | `GET/POST /optimization/warehouses/:id/...` (ABC/XYZ, slotting plan, replenishment, workforce), `POST /optimization/loading/plan` | административные/аналитические роли |
| `analytics/.../analytics.controller.ts` | `GET /analytics/dashboard`, `orders`, `inventory`, `tasks`, `utilization`, `employees/:id/kpi` | по ролям |
| `sync/.../sync.controller.ts` | `POST /sync/push`, `GET /sync/pull` | по JWT |
| `health/health.controller.ts` | `GET /health`, `/health/live`, `/health/ready` | публичные |
| `infrastructure/metrics/metrics.controller.ts` | `GET /metrics` | публичный (только для scrape, защиты нет) |

Всего около 75 HTTP-маршрутов. Глобального `APP_GUARD` для JWT нет: `ThrottlerGuard` — единственный глобальный guard (`app.module.ts`). Новый контроллер без `@UseGuards(AuthGuard('jwt'), RolesGuard)` будет открыт. Сейчас таких два: `health`, `metrics` — намеренно.

## Валидация и ошибки

- Глобальный `ValidationPipe` (`bootstrap.ts`) с `transform` и `enableImplicitConversion`. DTO с `class-validator`: UUID, enum, `Min(1)` для количеств.
- Ошибки — `AppException` (`shared/exceptions/app.exception.ts`) с фабриками `unprocessable`, `conflict`; глобальный `HttpExceptionFilter`.
- Ответы оборачивает `TransformInterceptor` в `{ items, nextCursor }` для списков; `health` и `metrics` исключены.
- Курсорная пагинация `(createdAt, id)` в списках (проверено unit-тестом `movement-page.spec.ts`).

## Домен и бизнес-правила

### Склад и ячейки
- `warehouses`, `zones`, `cells` (с `aisle`, `bay`, `level`, `position`, `max_weight`, `max_volume`, `is_occupied`). Массовое создание ячеек (`cells/bulk`).
- Нет сущности «стеллаж» отдельно: позиция задаётся полями ячейки.
- Проверки вместимости и активности ячейки — в `stock-move.ts` (`is_active`, `max_weight`, `max_volume` через `lockCells`).

### Товары
- `products`: sku, name, unit (enum), weight, volume, `min_stock_level`, `max_stock_level`, `reorder_point`, `barcode`, `attributes` (jsonb). Создание товара требует только `sku` и `name`; без ячейки и без остатка.
- Партии: таблица `batches` существует, но движения используют `lot_number`, `serial_number`, `expiry_date` прямо в `inventory_items`/`inventory_movements`. Использование `batches` в бизнес-операциях не подтверждено.

### Остатки и движения (сильная часть)
- `inventory_items`: количество, `reserved_quantity` с ограничением `reserved <= quantity`, `quantity >= 0`, уникальность серийного номера на tenant и уникальность стокового идентификатора (миграция 016).
- `applyStockMove` (`stock-move.ts`): блокировка источника `FOR UPDATE`, проверка `fromCellId` соответствия текущей позиции, принадлежности склада, серийного количества (`assertSerialQuantity`), активности ячеек, доступного остатка (`quantity - reserved`), поиск совпадающей позиции в целевой ячейке с `FOR UPDATE`, вставка или обновление. Тесты: `stock-move.pg.spec.ts` (по PG, ручной DDL).
- `assertMoveShape` (`stock-identity.ts`): `ADJUSTMENT` через move запрещён; допустимы типы `MOVE_TYPES`. `TRANSFER` требует исходную ячейку.
- `adjust` (`stock-adjust.ts`): ожидаемое количество (`expectedQuantity`) — оптимистическая проверка версии; `actualQuantity` или `delta`; запрет уйти ниже резерва; запись проводки. Повтор не пишет вторую проводку (по PG-тесту `stock-adjust.pg.spec.ts`).

### Приёмка
- `receiveLine` → `applyReceipt` (`receive-stock.ts`): блокировка заказа и строки `FOR UPDATE`, создание или увеличение `inventory_items`, таблица `inbound_receipts` (миграция 018), `placeReceipt` → `applyPlace` переносит в ячейку.
- Приёмка **всегда** идёт через заказ (`orders.type` приёмочного типа). Складское задание `RECEIVE` в `tasks` существует как тип, но связь с приёмкой не подтверждена.

### Заказы
- `OrderStatus`: DRAFT → CONFIRMED → IN_PICKING → PICKED → IN_PACKING → PACKED → SHIPPED → DELIVERED → RETURNED; CANCELLED из нетерминальных (матрица `STATUS_TRANSITIONS` в `order.entity.ts`).
- `confirm` → `applyConfirm` (резервирование, политика `FEFO` в вызове, `order_reservations`).
- Отбор `pickLine` → `applyPick` (`order-commands.ts`): строка в `order_picks` — **таблица не создана миграцией**.
- Отгрузка `shipOrder` → `applyShip` (`fulfill-stock.ts`): списание, снятие резерва, движение `OUTBOUND`, частичная отгрузка при `allowPartial`. Тест на PG заявлен, но DDL вручную.
- **Обход**: `transitionStatus` (`orders.service.ts` ~237–321) для SHIPPED/DELIVERED/PICKED/PACKED/IN_PACKING/IN_PICKING только меняет `order.status`. Маршруты `POST /orders/:id/ship` (без commandId), `/mark-picked`, `/mark-packed`, `/start-packing`, `/deliver` вызывают именно его. Списания нет.

### Задачи
- Типы: PICK, PACK, RECEIVE, PUT_AWAY, TRANSFER, COUNT, INSPECT, REPLENISH и др. (`task.entity.ts`).
- `claimTask` → `task-lifecycle.ts` (~строка 30–45): `UPDATE tasks … WHERE id = (SELECT … WHERE status='PENDING' AND assigned_to IS NULL … FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id`. Параллельные claim не получают одну задачу дважды (по коду; тест 20 параллельных claim в BP-12 в этом прогоне не повторялся).
- `completeTask` (`tasks.service.ts` ~337): для TRANSFER вызывает `applyStockMove` в той же транзакции; повтор не пишет второе движение (по описанию; PG-тест `task-lifecycle.pg.spec.ts`).
- `task_events` и `task_effects` используются в коде, но таблиц в миграциях нет.
- `decideTaskAccess` (BP-04) — проверка исполнителя общая для HTTP и sync (по описанию в аудите; в этом прогоне не проверено отдельно).

### Sync (offline push/pull)
- `sync.service.ts`: `push` — пакет операций с `opId`; `claimAndApply` пишет ключ, эффект и результат в одной транзакции; тот же `opId` с другим телом → `CONFLICT` (`body_hash` из миграции 019). `pull` — курсор и снимок.
- Таблица `sync_operations` (миграции 013, 019), `user_sessions` (014).
- Тест `sync-ledger.pg.spec.ts` заявлен на PG (`bp13`), в этом прогоне не запускался.

### Сотрудники
- `employees.service.ts`: создание учётки, смена роли, профиля, деактивация (с отзывом сессий), назначение складов (`employee_warehouses`), смены (`employee_shifts`), PIN, журнал `admin_actions`.
- Нет приглашения по email, нет самостоятельной регистрации.

### Аналитика и оптимизация
- `analytics.service.ts`: SQL-агрегации по заказам, остаткам, задачам, KPI. SKU с `qty <> 0` в low-stock (фильтр, по `PROJECT_AUDIT` A15).
- `optimization/`: ABC/XYZ (`abc-xyz.ts`), размещение (`slotting-engine.ts` + Hungarian `hungarian.ts`), прогноз Holt–Winters (`holt-winters.ts`), упаковка (`guillotine-packer.ts`), загрузка транспорта (`LoadingService`), трудозатраты (`workload.ts`). Unit-тесты есть (`*.spec.ts` в `domain/`).
- Применение плана размещения (`slotting-command.ts`) — dry-run, подтверждение, повтор, устаревший план. Таблица `slotting_applications` не создана миграцией.

## Auth и сессии

- Пароль: `bcryptjs`, cost 12 (`auth.service.ts`, `hashPassword`). PIN — отдельный bcrypt-хеш.
- JWT: `JWT_SECRET` и `JWT_REFRESH_SECRET` обязательны, минимум 32 символа (`config/index.ts`, Joi). `JWT_REFRESH_EXPIRES_IN` = 7d.
- Refresh: сессия в `user_sessions` (`jti`, SHA-256 токена, ротация, `previous_refresh_hash`), отзыв при повторе. `JwtStrategy` проверяет пользователя, tenant и отзыв на каждом запросе (BP-03, по unit-тестам `jwt.strategy.spec.ts`).
- Остаток: колонка `users.refresh_token_hash` (миграция 002) и запись `user.repository.ts:62` сохранились рядом с `user_sessions`. Какой механизм действителен в auth-потоке, по коду не разрешено однозначно. Требуется проверка и удаление мёртвого пути.
- Блокировка по неудачным попыткам есть: 5 попыток (`MAX_FAILED_LOGINS`), блокировка на 15 минут (`LOGIN_LOCK_MS`), счётчик и `login_locked_until` в `users` (миграция 014); сброс счётчика при успешном входе (`auth.service.ts`, пароль и PIN). Глобальный throttler на Redis (`THROTTLE_TTL`, `THROTTLE_LIMIT`) — дополнительный уровень.
- Helmet подключён (`bootstrap.ts`, `helmet ^7.1.0`), HSTS — только в production. CORS с явным списком origin.

## Event-driven, фон, кеш, логирование

- События: внутрипроцессный `EventBusService` (`event-bus.service.ts`), публикация после коммита (inventory.moved публикуется только при отсутствии внешней транзакции — `inventory.service.ts`), `event-outbox.ts` пишет в `domain_outbox` внутри транзакции.
- Фоновых задач не найдено: нет `@Cron`, `@nestjs/schedule`, очередей (BullMQ, RabbitMQ, Kafka), `setInterval` вне спеков. Функция `purgeExpiredLedger` (`sync-ledger.ts:161`, срок `LEDGER_RETENTION_MS` = 90 дней) существует, но автоматически не вызывается.
- Кеш: Redis используется только для throttler. Кеша данных нет.
- Логирование: `Logger` NestJS, `LoggingInterceptor`, `CorrelationIdMiddleware`. Структурированных JSON-логов нет.
- Аудит действий: таблица `admin_actions` (для сотрудников); для движений — `inventory_movements.performed_by`; для заказов — `created_by`, `confirmed_by` и события. Единого журнала аудита всех изменений нет.
- Метрики: собственный `MetricsService` (`infrastructure/metrics/metrics.service.ts`, внутренние типы Counter/Gauge, текст в формате Prometheus), `/metrics` без защиты. Библиотеки `prom-client` в зависимостях нет.

## Транзакции и конкуренция

Сильная сторона. Все операции остатков, приёмки, отбора, отгрузки, задач открыты в транзакции с блокировкой строк. Порядок блокировки: ячейки по id (`lockCells`), источник и целевая позиция (`stock-move.ts`), заказ → строки (`order-commands.ts`). Порядок единообразен, deadlock-риска в проверенных путях не выявлено.

Слабое место: часть операций создаёт проводки не через общий путь (`transitionStatus`), см. выше.

## Идемпотентность

- Sync: `opId` + `body_hash`.
- Приёмка и отбор: `commandId` в `receiveLine`, `pickLine`, `shipOrder`.
- Adjust: `expectedQuantity` как версия.
- `placeReceipt` и `move` — без явного ключа идемпотентности (повтор создаст второе движение).

## Тесты backend (запуск в этом аудите)

- `npx tsc --noEmit --incremental false` — **exit 0**.
- `npx jest --runInBand` — **32 suites passed, 9 skipped; 205 tests passed, 23 skipped** (skipped — `*.pg.spec.ts` без `RUN_STOCK_PG`).
- E2E (`test/*.e2e-spec.ts`) и PG-спеки не запускались: нет тестовой БД.

## Связность модулей

- `inventory` ↔ `orders`: приёмка и отгрузка вызывают SQL-функции из `inventory/application/services`. Проверено.
- `tasks` → `inventory` (`applyStockMove`) для TRANSFER. Проверено.
- `sync` → `inventory`/`tasks`/`orders` через `sync.service.ts`. Проверено частично.
- `analytics` и `optimization` читают таблицы других модулей напрямую (SQL). Граница модулей нарушена.
- Общая база TypeORM-сущностей и SQL-функций: зависимость модулей от схемы БД жёсткая.

## Ответы на вопросы запроса

- **Работает ли без сложной складской топологии?** Да, при одной ячейке/складе, но создание заказа и приёмка всё равно требуют заказа; поэтому «простого» поступления нет.
- **Учёт без обязательной ячейки?** Да (`cell_id` nullable).
- **Поступление без складского задания?** Да — задание не нужно; но нужен заказ приёмки.
- **Списание без отбора?** Да: `move` OUTBOUND, `adjust`.
- **Использование одним человеком?** Технически да; функционально — нет проверки «себя самого» и нет процесса согласования (не требуется).
- **Какие сущности мешают?** Обязательный `orders.warehouse_id`, обязательная связка приёмки с заказом, отбор/отгрузка через заказ.
- **Ограничения на уровне backend:** `reserved <= quantity`, `quantity >= 0`, серийные номера уникальны, `cells`/`zones` обязательны для создания склада-топологии.
