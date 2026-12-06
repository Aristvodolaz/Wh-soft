# BluePrint WMS — технический аудит

Дата: **6 декабря 2026 года**. Базовый коммит: `c581f303d2372aa071251b5f8ed354db1bbb3b52` (`main`).

[README](../README.md) · [Последовательные задачи](IMPLEMENTATION_TASKS.md)

## Вывод

Проект имеет содержательный серверный фундамент: девять функциональных направлений, миграции PostgreSQL, веб-интерфейс, алгоритмы оптимизации и offline-библиотеку. Однако наличие экранов и переходов статусов пока не означает готовность к учёту реального склада. Основные блокеры — корректность движения запасов, права исполнителя, конкурентные изменения, восстановление sync и несогласованность клиентского и серверного контрактов.

Следующий полезный результат разработки — воспроизводимый пилот **«приёмка → размещение → резерв → отбор → отгрузка → сверка»** с подтверждёнными остатками и журналом действий. Расширять маркетплейсы и мобильный клиент следует после стабилизации этого цикла.

## Область и метод

Проверены структура отслеживаемых файлов, manifests и lock-файлы, серверные домены auth/warehouse/inventory/orders/tasks/employees/analytics/optimization/sync, HTTP-контроллеры, сервисы ключевых операций, сущности и миграции, инфраструктура событий/Redis/WebSocket/метрик, API-слой web, основные операционные страницы, offline-движок, тестовые конфигурации, лендинги и конфигурация развёртывания. Сопоставлены текущий код и исторические roadmap.

Отдельно просмотрены локальный `landing/server.js`, генераторы документов и состав `deck/` как сопутствующие материалы. Неотслеживаемые DOCX/PPTX не являются доказательством реализации функций; их содержание и экономические расчёты не проходили отдельную экспертизу. Локальные `.claude/worktrees` — дубликаты рабочих копий, а не самостоятельные компоненты продукта.

Это статический инженерный аудит с запуском доступных тестов и сборок, **не** проверка работающей production-системы и не утверждение, что прочитана каждая строка каждого бинарного артефакта. PostgreSQL/Redis e2e, браузерный сквозной прогон, нагрузка, проверка всех пакетов на CVE и реальная работа ТСД не выполнялись. Docker CLI в окружении не обнаружен; существующую `.env` не использовали для запуска операций в неизвестной БД.

## Проверки

Среда: Windows / PowerShell, Node.js `22.14.0`, npm `10.9.2`. Использованы существующие `node_modules`, без переустановки по lock-файлам. Поэтому воспроизводимость чистого `npm ci` остаётся отдельной задачей.

| Проверка | Результат | Значение |
| :--- | :--- | :--- |
| Backend Jest, штатный запуск | 11 suites passed, 1 failed; 110 tests passed, 15 failed | В тестовом модуле TasksService отсутствует UserRepository |
| Backend `tsc --noEmit --incremental false` | Успех | Статическая типизация проходит |
| Backend `npm run build` | Успех | NestJS собирается |
| Web Jest, штатный запуск | 9 suites passed, 4 failed; 104 tests passed, 14 failed | Включает дубликаты из `.claude/worktrees`, поэтому это не чистая метрика основного приложения |
| Web Jest, только `src` | 6 suites passed, 1 failed; 75 tests passed, 1 failed | В employees-тесте `getByRole('combobox')` неоднозначен; есть предупреждение об открытых async handles |
| Web `npm run type-check` | Успех | Тесты исключены из tsconfig, их корректность этим не подтверждается |
| Web production build, повтор вне sandbox | Ошибка lint после успешной компиляции | Неиспользуемые `_` в warehouses/page.tsx:69 и `_why` в offline/sync-engine.ts:150 |
| Landing production build, повтор с сетью | Ошибка next/font Google loader | `Cannot read properties of null (reading '1')` при обработке Manrope; сборка не подтверждена |
| Backend e2e / миграции / seed | Не запускались | Нет подготовленной отдельной тестовой инфраструктуры |
| Git remote | `origin/main` совпадал с базовым SHA | История перед документированием синхронна |

Команда для отдельного web-прогона из `web-BluePrint`: `node node_modules/jest/bin/jest.js --runInBand --roots ./src --silent`. Ограничение `roots` использовано только для диагностики и не исправляет конфигурацию проекта.

Первый web build остановился на `EPERM` при создании `.next/types/app/(dashboard)/orders/[id]`; первый landing build — на DNS-доступе к Google Fonts (`Exo 2`, `Manrope`). После повторной проверки вне этих ограничений выявлены ошибки, указанные в таблице. Причина ошибки font loader отдельно не локализована: требуется проверить версию загрузчика и фактический ответ сервиса либо перейти на локальные шрифты. Backend build прошёл; web/landing нельзя считать готовыми к production-сборке.

## Карта компонентов

| Компонент | Состояние | Что важно завершить |
| :--- | :--- | :--- |
| Auth и users | Пароль/PIN, JWT/refresh, список активных пользователей | Сессии, отзыв доступа, refresh-клиент, CRUD сотрудников |
| Warehouse | CRUD складов, зоны, создание и чтение ячеек | Tenant-связи, общие правила вместимости/активности |
| Inventory | Каталог, сканирование, остатки, move | Приёмка, adjustment, партии, конкуренция, история |
| Orders | Строки и машина переходов статуса | Транзакционное создание, резервы, реальные pick/ship |
| Tasks | Назначение, claim/auto-assign, lifecycle | Владение задачей, атомарность, эффекты складских заданий |
| Employees | Пустой серверный модуль; локальный Zustand CRUD | Сервер как источник истины, роли/PIN/склады/смены |
| Analytics | SQL-агрегации и KPI | Семантика метрик, timezone, валидные первичные данные |
| Optimization | Прогноз, ABC/XYZ, размещение, упаковка, трудозатраты | Безопасное применение планов и проверка качества |
| Sync | Push/pull и ledger; клиентский outbox | Общая транзакция, recovery, порядок, изоляция кеша, UI |
| Web | Операционные страницы, таблицы, формы, сканер | Контракт API, достоверный результат операций, integration tests |
| Landing | Next.js и локальный альтернативный Node-лендинг | Выбрать каноническую версию, надёжно хранить заявки |
| Android | Три Markdown-документа | Gradle-проект, приложение, сборка и реальные устройства |

## Подтверждённые находки

P0 — блокирует безопасный учёт или контроль доступа; P1 — блокирует достоверный пилот; P2 — следующая очередь. Приоритет отражает последствия, а не обязательную последовательность работ.

### A01 · P1 · Репозиторий и тесты захватывают локальные worktree

В Git есть три записи `160000` внутри `backend-BluePrint/.claude/worktrees` и `web-BluePrint/.claude/worktrees`. Обычный `git status` падает на старом пути `D:/BluePrint/.git/worktrees/relaxed-aryabhata`. Корневого `.gitignore` нет; корневые `node_modules` видны как untracked. [Jest web](../web-BluePrint/jest.config.ts) не ограничивает roots и подбирает вложенные копии тестов. GitHub Actions workflow среди отслеживаемых файлов не найден.

**Задачи:** BP-01, BP-02. Удалять нужно ссылки из индекса, сохраняя пользовательские рабочие папки.

### A02 · P0 · Проверка прав исполнителя различается между HTTP и sync

[TasksService](../backend-BluePrint/src/modules/tasks/application/services/tasks.service.ts) в `startTask` игнорирует `_userId`; `completeTask`/`failTask` не проверяют assignee. [HTTP-контроллер](../backend-BluePrint/src/modules/tasks/interface/controllers/tasks.controller.ts) допускает WORKER и передаёт вызов напрямую. Между тем [SyncService.ownTask](../backend-BluePrint/src/modules/sync/application/services/sync.service.ts) проверяет исполнителя. Работник, знающий ID задачи коллеги того же tenant, проходит HTTP-проверку роли.

**Задача:** BP-04. Авторизация должна жить в общем application-слое и одинаково работать для обоих каналов.

### A03 · P0 · Tenant-фильтрация корня не обеспечивает целостность связанных ID

[InventoryService.move](../backend-BluePrint/src/modules/inventory/application/services/inventory.service.ts) блокирует и проверяет исходный остаток, но не загружает целевую ячейку с проверкой tenant/warehouse/активности. Обновление `Cell` выполняется по одному `id`. [OrdersService](../backend-BluePrint/src/modules/orders/application/services/orders.service.ts) принимает warehouse/product ID без соответствующей tenant-проверки; [TasksService.createTask](../backend-BluePrint/src/modules/tasks/application/services/tasks.service.ts) напрямую сохраняет связанные ID и `assignedTo`. В [миграции остатков](../backend-BluePrint/src/infrastructure/database/migrations/1710000000007-CreateInventoryItems.ts) внешние ключи одноуровневые по UUID, а не составные по tenant.

**Задача:** BP-05. Нельзя заявлять «полную изоляцию на уровне БД» на основании одного поля `tenant_id`.

### A04 · P0 · Перемещения могут смешивать партии и терять конкурентные изменения

В [InventoryService.move](../backend-BluePrint/src/modules/inventory/application/services/inventory.service.ts) целевой остаток выбирается по product/cell/warehouse/tenant, без lot/serial/expiry. Он не блокируется перед read-modify-write; уникального ключа складской идентичности в миграции нет. Два источника могут создать два назначения или перезаписать прирост существующего назначения. Освобождение ячейки основывается только на одной исходной строке, хотя в ней могут оставаться другие товары.

**Задача:** BP-06. Нужны PostgreSQL concurrency-тесты; mocks этого не доказывают.

### A05 · P0 · Инвентаризация показывает успех без изменения количества

[Экран audit](../web-BluePrint/src/app/(dashboard)/inventory/audit/page.tsx) отправляет `Math.abs(delta)` с одинаковыми from/to и типом ADJUSTMENT. [Сервис move](../backend-BluePrint/src/modules/inventory/application/services/inventory.service.ts) всегда сначала вычитает, затем прибавляет на назначение, не различая экономический смысл типов. Для корректировки 10 → 8 итог остаётся 10; знак положительной корректировки также потерян. При достаточном доступном остатке операция может вернуть успех.

**Задача:** BP-07. Корректировка должна быть самостоятельной командой с причиной и проверкой версии остатка.

### A06 · P1 · Журнал движений и вложенные данные не согласованы с API

[inventory-api.ts](../web-BluePrint/src/features/inventory/api/inventory-api.ts) запрашивает `GET /inventory/movements`, которого нет в [контроллере](../backend-BluePrint/src/modules/inventory/interface/controllers/inventory.controller.ts). UI использует `item.product`, но response-mappers остатков и строк заказа возвращают ID и скалярные поля без вложенного product. [Picking](../web-BluePrint/src/app/(dashboard)/orders/[id]/picking/page.tsx) ищет штрихкод через `item.product?.sku`.

**Задача:** BP-08. Зафиксировать DTO, реализовать журнал, проверить UI на настоящем API.

### A07 · P0 · Заказ меняет статус без полного складского проведения

[OrdersService](../backend-BluePrint/src/modules/orders/application/services/orders.service.ts) сохраняет заказ и строки последовательно вне общей транзакции. `transitionStatus` изменяет статус и даты, но не резервирует и не списывает товар. [Приёмка](../web-BluePrint/src/app/(dashboard)/receiving/page.tsx) заканчивается confirm; [сборка](../web-BluePrint/src/app/(dashboard)/orders/[id]/picking/page.tsx) хранит отметки в React Set и отправляет общий mark-picked. Серверный `pickedQuantity` таким способом не проводится.

**Задачи:** BP-09–BP-11. Разделить документ заказа и факт движения; связать их атомарными командами.

### A08 · P0 · Claim и auto-assign не защищены от гонки

[TasksService](../backend-BluePrint/src/modules/tasks/application/services/tasks.service.ts) читает PENDING, затем сохраняет ASSIGNED отдельным действием. Одну задачу могут одновременно получить несколько работников. Аналогичные read-check-save переходы требуют контроля версии; завершение складской задачи само по себе не проводит остатки.

**Задача:** BP-12. Назначение — через условный UPDATE либо блокировку в транзакции; побочные эффекты — ровно один раз.

### A09 · P0 · Sync ledger не атомарен с бизнес-операцией

[SyncService.processOne](../backend-BluePrint/src/modules/sync/application/services/sync.service.ts) отдельно записывает PROCESSING, вызывает `execute`, затем `finish`. Если move уже закоммичен, а finish падает, обработчик удаляет ledger-запись и предлагает RETRY: повтор может списать товар ещё раз. При остановке процесса между claim и finish операция остаётся IN_FLIGHT без механизма восстановления. Backdate выполняется также отдельно от перехода задачи.

**Задача:** BP-13. Это вывод из последовательности транзакций; runtime crash-injection не выполнялся. Наличие unique opId и unit-тестов недостаточно для гарантии exactly-once эффекта.

### A10 · P1 · Offline-движок пока не даёт готового offline-сценария

Импортов `SyncEngine` в рабочие страницы нет. [SyncEngine](../web-BluePrint/src/shared/lib/offline/sync-engine.ts) выбирает готовые к отправке записи после фильтра `nextAttemptAt`, поэтому более поздняя операция может обогнать отложенную предыдущую. Cursor общий, а pull может меняться по warehouse. Сервер возвращает только задачи текущего assignee, поэтому переназначенная задача не попадает в delta прежнего работника. [IndexedDbStore](../web-BluePrint/src/shared/lib/offline/indexeddb-store.ts) по умолчанию использует общий `wms-terminal`; tenant/user-изоляцию нужно задать при интеграции.

**Задача:** BP-14. Нужны transport, очередь конфликтов, изоляция сессий, snapshot/tombstone и браузерные тесты IndexedDB.

### A11 · P1 · Клиент real-time несовместим с сервером

[use-websocket.ts](../web-BluePrint/src/shared/hooks/use-websocket.ts) создаёт браузерный `new WebSocket('/ws?...')`; [gateway](../backend-BluePrint/src/infrastructure/websocket/websocket.gateway.ts) работает через Socket.IO namespace `/ws`. Это разные протоколы. Названия order-событий также расходятся. Gateway и [EventBus](../backend-BluePrint/src/infrastructure/event-bus/event-bus.service.ts) живут внутри процесса, а Kubernetes задаёт две реплики.

**Задача:** BP-15. Согласовать протокол, события, lifecycle токенов и межрепличную доставку.

### A12 · P0 · Refresh-клиент может ожидать самого себя; серверу нужна полноценная модель сессий

[interceptors.ts](../web-BluePrint/src/shared/api/interceptors.ts) отправляет refresh тем же клиентом. Его ответ 401 при `isRefreshing=true` ставится в очередь ожидания refresh, который ждёт завершения этого запроса. Очередь имеет только resolve-ветку, отказ не завершает подписчиков. Обновление storage не синхронизирует Zustand-токен.

[AuthService](../backend-BluePrint/src/modules/auth/application/services/auth.service.ts) хранит один bcrypt-хеш полного refresh JWT на пользователя, не использует уникальный session/jti и не делает атомарную ротацию. Для длинного токена требуется digest без ограничения bcrypt на первые 72 байта. [JwtStrategy](../backend-BluePrint/src/modules/auth/application/strategies/jwt.strategy.ts) возвращает payload без проверки актуального статуса пользователя. В клиентских auth/storage/interceptor остались диагностические логи токенов и содержимого ответов.

**Задача:** BP-03. Деактивацию, logout/revoke, параллельный refresh и повторное использование покрыть негативными тестами.

### A13 · P1 · Сотрудники и интеграции не являются полноценными серверными функциями

[EmployeesModule](../backend-BluePrint/src/modules/employees/employees.module.ts) пуст. [EmployeeStore](../web-BluePrint/src/features/employees/store/employee-store.ts) сохраняет профили в локальный Zustand persist под общим `wms-employees`; серверный users API предоставляет список. Локальное создание карточки не создаёт авторизуемого пользователя. [Экран integrations](../web-BluePrint/src/app/(dashboard)/integrations/page.tsx) имитирует проверку `setTimeout` и сообщает успех.

**Задачи:** BP-16, BP-20. До появления backend-коннекторов UI должен ясно обозначать демонстрационный режим.

### A14 · P1 · Конфигурация эксплуатации расходится с bootstrap

В [.env.example](../backend-BluePrint/.env.example) CORS перечисляет 3000/3001, тогда как web работает на 3040. [main.ts](../backend-BluePrint/src/main.ts) включает URI versioning, а [Dockerfile](../backend-BluePrint/Dockerfile) и [deployment](../backend-BluePrint/k8s/deployment.yaml) проверяют `/api/health`. HealthController не version-neutral: ожидаемый маршрут — `/api/v1/health`. E2E bootstrap не воспроизводит весь production bootstrap. `APP_ENV` управляет приложением, Dockerfile задаёт только `NODE_ENV`.

[MetricsController](../backend-BluePrint/src/infrastructure/metrics/metrics.controller.ts) возвращает текст Prometheus, но глобальный [TransformInterceptor](../backend-BluePrint/src/shared/interceptors/transform.interceptor.ts) оборачивает любой результат в JSON. В Kubernetes scrape-path тоже без `/v1`. `.dockerignore` отсутствует при `COPY . .`. Миграции автоматически не запускаются; npm migration CLI требует dev-зависимости, отсутствующие в runner. TLS БД использует `rejectUnauthorized: false`.

**Задачи:** BP-02, BP-17. Проверить реальные HTTP-ответы контейнера, а не только YAML.

### A15 · P2 · Аналитика и оптимизация требуют продуктовой валидации

[AnalyticsService](../backend-BluePrint/src/modules/analytics/application/services/analytics.service.ts) считает low/out-of-stock по строкам остатков, а не агрегированным SKU; один SKU в нескольких ячейках может исказить метрику. День определяется CURRENT_DATE БД, хотя у склада есть timezone. [WorkforceService](../backend-BluePrint/src/modules/optimization/application/services/workforce.service.ts) берёт всех WORKER tenant без фактических назначений на склады/смены. [SlottingService.apply](../backend-BluePrint/src/modules/optimization/application/services/slotting.service.ts) создаёт задания без идентификатора применённого плана и защиты от повторного применения; требования к зависимым перемещениям описаны текстом, не исполняемым графом.

**Задача:** BP-18. Алгоритмические unit-тесты проходят, но это не доказательство экономического эффекта на реальном складе.

### A16 · P1/P2 · Лендинги, документация и лицензирование расходятся

[Next.js subscribe](../landing-BluePrint/app/api/subscribe/route.ts) хранит персональные данные в локальном JSON, без распределённой записи, schema-валидации всех полей и ограничения частоты POST; CSV строится прямой интерполяцией значений без полноценного escaping и защиты от формул. Локальный альтернативный `landing/server.js` отправляет заявки в Telegram при заданных переменных, но считает ответ успешным даже при HTTP-ошибке Telegram; при отказе записи в файл это может скрыть потерю заявки. Этот `landing/` не отслеживался Git на момент аудита.

В старом README заявлялись готовый Android и корневая MIT-лицензия. Android содержит только три документа, корневого LICENSE нет, backend имеет `UNLICENSED`, у web отдельный LICENSE. Исторический tracker отмечает `.dockerignore` выполненным, хотя файла нет.

**Задачи:** BP-19–BP-21. Новый README исправляет описание текущего состояния, но не реализует недостающие функции.

## Как использовать результат

Порядок, зависимости, исполнители и проверяемые критерии даны в [IMPLEMENTATION_TASKS.md](IMPLEMENTATION_TASKS.md). Отмечать задачу выполненной следует после регрессионной проверки и обновления отчёта. Успешная компиляция не закрывает найденные проблемы авторизации, гонок и учёта.
