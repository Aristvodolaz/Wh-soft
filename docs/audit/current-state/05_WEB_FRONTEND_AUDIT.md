# 05. Аудит web-фронтенда

Источник: `web-BluePrint/src`. Next.js 14.2.29, App Router, React 18, TanStack Query 5, Zustand 4. Проверки: `tsc --noEmit` — **exit 0**. `next lint` и `next build` в этом прогоне не запускались. `npm test` **не запускается** (см. ниже).

## Состояние тестов

`jest.config.ts` не компилируется: ошибка TS2345 (несовпадение типов `fakeTimers` между `jest` 30 и `next/jest`). Проверка с `TS_NODE_TRANSPILE_ONLY=1` падает на `module`/`moduleResolution` (`bundler`) в tsconfig. В результате ни один web-тест в этом аудите не выполнен. Запись «web — 76 tests passed» из `docs/PROJECT_AUDIT.md`/README подтвердить не удалось. CI-джоб `web` падает на шаге `npm test`.

## Карта страниц

| Маршрут | Файл | Назначение | Основной API | Зависимость от топологии | Оценка сложности |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `/login` | `(auth)/login/page.tsx` | Вход (email/пароль) | `POST /auth/login` | нет | 1 форма |
| `/dashboard` | `(dashboard)/dashboard/page.tsx` | KPI, заказы, активные задачи | `/analytics/dashboard`, `/tasks/my` | средняя | 0 действий, сводка |
| `/analytics` | `analytics/page.tsx` | Сводки по заказам, остаткам, задачам, загрузке | `/analytics/*` | средняя | просмотр |
| `/analytics/recommendations` | `analytics/recommendations/page.tsx` | Просмотр плана размещения (`PlanReview`) | страница передаёт **захардкоженную константу** бэктеста на 2 выборках (MAE 2.5, «no savings claimed»), серверный API не вызывается | высокая | экран показывает демо-данные, не рекомендации склада |
| `/inventory` | `inventory/page.tsx` | Остатки, поиск, перемещение (move) | `/inventory`, `/inventory/move`, `/inventory/scan` | высокая: требует склада и ячейки | 3–4 действия на перемещение |
| `/inventory/products` | `inventory/products/page.tsx` | Каталог товаров | `/inventory/products` | нет | форма создания: sku, name |
| `/inventory/audit` | `inventory/audit/page.tsx` | Инвентаризация (корректировка) | `POST /inventory/adjust` | высокая | построчно; показывает конфликт версии |
| `/receiving` | `receiving/page.tsx` | Приёмка: создание заказа, строка, размещение | `/orders`, `/orders/:id/items`, `/receive`, `/place`, `transitions` | высокая | многошаговый мастер (5 шагов в коде) |
| `/orders` | `orders/page.tsx` | Список заказов | `/orders` | средняя | список |
| `/orders/[id]` | `orders/[id]/page.tsx` | Карточка заказа, переходы статусов | `/orders/:id`, `/confirm`, `/start-picking`, `/mark-picked`, `/start-packing`, `/mark-packed`, `/ship`, `/deliver`, `/cancel` | высокая | много кнопок, разные переходы |
| `/orders/[id]/picking` | `orders/[id]/picking/page.tsx` | Сборка сканированием | `/orders/:id/picks`, `/mark-picked` | высокая | сканер штрихкода |
| `/tasks` | `tasks/page.tsx` | Задания: назначение, claim, auto-assign | `/tasks`, `/tasks/:id/assign`, `/auto-assign` | высокая | фильтры и таблица |
| `/tasks/my` | `tasks/my/page.tsx` | Личная очередь работника | `/tasks/my`, `/start`, `/complete`, `/fail` | средняя | для WORKER |
| `/warehouses` | `warehouses/page.tsx` | Список складов, создание | `/warehouses` | высокая | 2–3 поля |
| `/warehouses/[id]` | `warehouses/[id]/page.tsx` | Зоны, массовое создание ячеек, тепловая карта | `/warehouses/:id/zones`, `/cells/bulk`, `zones/:zoneId/cells` | высокая | ввод диапазонов ячеек |
| `/employees` | `employees/page.tsx` | Сотрудники: создание, роль, профиль, деактивация | `/employees/*`, `/users` | средняя | формы |
| `/integrations` | `integrations/page.tsx` | Список интеграций (маркетплейсы и др.) | **нет серверного API** (в backend нет `/integrations`) | — | экран-витрина; «сохранено» показывается после локальной проверки |
| `/settings` | `settings/page.tsx` | Настройки | нет | — | заглушка `EmptyState` («Конфигурация аккаунта, уведомлений и разрешений»), функций нет |

Лишние для предпринимателя с парой товаров (кандидаты на скрытие или упрощение): `/warehouses/[id]` (тепловая карта, зоны), `/analytics/recommendations`, `/integrations`, `/settings`, `/tasks` (auto-assign), `/orders/[id]/picking` (если нет отбора).

## Ключевые экраны: сценарии и действия

Количество действий оценено по коду формы и маршрута, без измерения времени на реальном устройстве.

- **Создать товар:** `/inventory/products` → форма (sku, name обязательны) → сохранить. 3 действия. Ячейка не нужна.
- **Принять поставку:** `/receiving` → выбрать склад → создать заказ приёмки → добавить строку (товар, количество, партия) → подтвердить → разместить в ячейку. Ориентировочно 8–12 действий, 5 шагов мастера.
- **Списать расходник:** `/inventory` → строка остатка → «переместить» с типом OUTBOUND → количество → сохранить. Требует выбора ячейки-источника. 4–5 действий.
- **Инвентаризация:** `/inventory/audit` → по строке ввести фактическое количество → сохранить. Конфликт версии показывается на строке (тест страницы).
- **Найти товар:** поиск в `/inventory` и `/inventory/products`; сканер `GET /inventory/scan`. 1–2 действия.

## Offline и real-time

- `shared/lib/offline/`: `indexeddb-store.ts`, `memory-store.ts`, `sync-engine.ts`, `terminal.ts`, `offline-session.ts` (разделение по tenant/user/warehouse). Тесты `offline.test.ts` в jsdom/fake-indexeddb заявлены как прошедшие (в этом прогоне не выполнены из-за Jest).
- Рабочие экраны не используют очередь: `use-online.ts`, `offline-banner.tsx` есть, но сценарий «работа без сети» end-to-end не подключён.
- `use-websocket.ts`: клиент Socket.IO; сервер проверяет `auth.token` (`socket-token.ts`).

## Авторизация в интерфейсе

- `shared/hooks/use-permissions.ts`: видимость пунктов меню по `permKey` (sidebar). Серверная проверка обязательна и есть в контроллерах; интерфейс — только UX.
- `shared/lib/storage.ts` (комментарий: «Tokens stay in localStorage, not cookies»): access и refresh токены в `localStorage`. `auth-store.ts` дополнительно использует `zustand/middleware persist`. Риск XSS-кражи токенов; HttpOnly cookie не используется.

## Контракт API (сверка путей)

Все вызовы из `features/*/api` сверены с контроллерами. Совпадают: `/orders/*`, `/tasks/*`, `/warehouses/*`, `/inventory/*`, `/employees/*`, `/analytics/*`, `/auth/*`, `/sync/*`.

Расхождения:
- `/integrations` — на сервере нет маршрута.
- `/analytics/recommendations` — страница есть, отдельного API-вызова нет; сервис оптимизации доступен через `/optimization/warehouses/:id/...`, связь в web не найдена.
- `/receiving` — страница есть, маршрута `receiving` на сервере нет (используется `orders`).
- Ответы `{ items, nextCursor }` (BP-08) — контракт совпадает по описанию; на PostgreSQL не проверялось.

## Качество кода и сборки

- `tsc` проходит. `next lint` не запускался в этом аудите (по отчёту BP-01 проходил).
- Файлы 14–30 строк (`settings`, `recommendations`) — заглушки или обёртки.
- Структура FSD-подобная: `app`, `widgets`, `features`, `entities`, `shared` — последовательно соблюдена.
- Текст интерфейса на русском; локализация не вынесена.

## Итоги по web

Сильные стороны: единый API-клиент с interceptors, TanStack Query, типизированные сущности, экраны операций (приёмка, сборка, задания, инвентаризация) реализованы и связаны с сервером. Слабые стороны: тесты не запускаются, часть экранов — витрины, offline не подключён, токены в localStorage, UX складских операций требует много шагов для малого бизнеса.
