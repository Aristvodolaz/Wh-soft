<div align="center">

# BluePrint WMS

### Склад, в котором каждое действие имеет адрес.

Управление складами, остатками, заказами и заданиями сотрудников.<br>
Веб-панель, серверное API и алгоритмы оптимизации в одном репозитории.

![NestJS](https://img.shields.io/badge/API-NestJS_10-E0234E?logo=nestjs&logoColor=white)
![Next.js](https://img.shields.io/badge/Web-Next.js_14-111827?logo=nextdotjs&logoColor=white)
![TypeScript](https://img.shields.io/badge/Code-TypeScript-3178C6?logo=typescript&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/Data-PostgreSQL_16-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/Cache-Redis_7-DC382D?logo=redis&logoColor=white)
![Stage](https://img.shields.io/badge/Stage-active_development-F59E0B)

[Запуск](#быстрый-запуск) · [Возможности](#что-есть-в-проекте) · [Архитектура](#архитектура) · [План развития](docs/IMPLEMENTATION_TASKS.md) · [Аудит](docs/PROJECT_AUDIT.md)

</div>

---

**BluePrint** — проект WMS для адресного хранения и управления работой склада. Менеджер видит остатки, заказы и загрузку сотрудников; работник получает задания и использует штрихкоды; аналитический слой рассчитывает KPI и рекомендации по размещению, пополнению и загрузке транспорта.

> **Статус: активная разработка.** Основные API и экраны реализованы, но сквозной складской цикл ещё требует доработки. Real-time, корректировки остатков и восстановление offline-операций имеют известные ограничения. Android пока представлен архитектурными документами. Подробности — в [аудите](docs/PROJECT_AUDIT.md) и [последовательном backlog](docs/IMPLEMENTATION_TASKS.md).

## Что есть в проекте

| Направление | Реализация | Текущая граница |
| :--- | :--- | :--- |
| **Адресное хранение** | Склады, зоны, массовое создание ячеек, поля веса и объёма | Проверки назначения и вместимости необходимо объединить с проведением операций |
| **Остатки и товары** | SKU, штрихкоды, остатки по ячейкам, транзакционное перемещение | Приёмка, корректировки и партийная идентичность требуют завершения |
| **Заказы** | Входящие и исходящие заказы, строки, переходы статусов | Статусы ещё не обеспечивают резервирование, фактический отбор и списание |
| **Задания** | Назначение, самостоятельный захват, начало и завершение, личная очередь | Нужны атомарное назначение и единые проверки исполнителя |
| **Аналитика** | Сводки заказов, остатков, занятости ячеек и KPI сотрудников | Метрики зависят от корректности первичных операций |
| **Оптимизация** | ABC/XYZ, план размещения, прогноз пополнения, загрузка транспорта, прогноз трудозатрат | Алгоритмы и API есть; эксплуатационная проверка и UI ещё нужны |
| **Доступ** | JWT, refresh, PIN работников, пять ролей, tenant-фильтры | Усиление сессий и межорганизационных связей включено в план |
| **Offline** | Серверные push/pull, журнал операций, IndexedDB/outbox-библиотека | Библиотека не подключена к рабочим экранам; необходима защита от сбоев |
| **Лендинг** | Next.js-страница и приём заявок | Заявки хранятся в JSON; внешние интеграции не подключены |

Роли: `SUPER_ADMIN`, `WAREHOUSE_ADMIN`, `MANAGER`, `WORKER`, `ANALYST`. Видимость пунктов меню не заменяет серверную проверку прав.

## Архитектура

```mermaid
flowchart LR
    User[Менеджер / работник] --> Web[Web · Next.js]
    Web -->|REST /api/v1| API[API · NestJS]
    Web -.->|Требуется согласовать протокол| WS[Socket.IO gateway]
    WS --- API
    API --> DB[(PostgreSQL)]
    API --> Redis[(Redis · rate limiting)]
    API --> Opt[Оптимизация и аналитика]
    Offline[Offline-библиотека · IndexedDB] -.->|Предстоит подключить к UI| Web
    Offline -.->|Контракт push / pull| API
    Landing[Лендинг · Next.js] --> Leads[Локальный JSON заявок]
```

Backend — модульный монолит с контроллерами, application-сервисами, сущностями и репозиториями. PostgreSQL хранит бизнес-данные; Redis используется инфраструктурой ограничения запросов. События распространяются через внутрипроцессный EventEmitter: это пока не надёжная распределённая очередь.

Frontend: Next.js App Router, React, TanStack Query, Zustand и Tailwind CSS. Код разделён на `app`, `widgets`, `features`, `entities` и `shared`.

```text
.
├── backend-BluePrint/
│   ├── src/modules/              # auth, warehouse, inventory, orders, tasks,
│   │                            # employees, analytics, optimization, sync
│   ├── src/infrastructure/       # database, Redis, events, WebSocket, metrics
│   ├── src/infrastructure/database/migrations/
│   ├── test/                     # e2e-сценарии
│   ├── docker-compose.yml        # API + PostgreSQL + Redis
│   └── k8s/                      # заготовки deployment/service/config
├── web-BluePrint/src/            # операторская веб-панель
├── landing-BluePrint/            # Next.js-лендинг
├── android-BluePrint/            # проектирование Android; сборки приложения нет
├── docs/
│   ├── PROJECT_AUDIT.md          # дефекты и результаты проверок
│   └── IMPLEMENTATION_TASKS.md   # задачи по порядку, зависимости, приёмка
└── README.md
```

У приложений отдельные `package.json` и lock-файлы. Корневой `npm install` не устанавливает зависимости всей платформы.

## Быстрый запуск

Инструкции рассчитаны на **локальную разработку**. Нужны Git, Node.js/npm и PostgreSQL 16 с Redis 7; удобнее поднять базы через Docker Compose. Dockerfile использует Node.js 20; аудит выполнен на Node.js 22.14.0. Единую поддерживаемую версию предстоит закрепить в CI.

### 1. Получить проект

```bash
git clone https://github.com/Aristvodolaz/Wh-soft.git
cd Wh-soft
```

### 2. Подготовить API

```bash
cd backend-BluePrint
npm ci
cp .env.example .env
```

В PowerShell вместо `cp` можно использовать `Copy-Item .env.example .env`.

В `.env` задайте:

```dotenv
APP_PORT=3030
APP_ENV=development
APP_CORS_ORIGIN=http://localhost:3040,http://localhost:3000
DB_HOST=localhost
DB_PORT=5432
DB_USER=wms_user
DB_PASSWORD=wms_password
DB_NAME=wms_db
DB_SSL=false
REDIS_HOST=localhost
REDIS_PORT=6379
```

Также замените `JWT_SECRET` и `JWT_REFRESH_SECRET` двумя разными случайными значениями длиной не менее 32 символов. Сгенерировать одно значение:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Запустите **только базы**, примените миграции и наполните отдельную локальную БД:

```bash
docker compose up -d postgres redis
npm run migration:run
npm run db:seed
npm run start:dev
```

`db:seed` создаёт демонстрационные организации и пользователей с известными паролями. Используйте его только в локальной или специально выделенной demo-БД.

### 3. Запустить веб-панель

В другом терминале, от корня репозитория:

```bash
cd web-BluePrint
npm ci
cp .env.example .env.local
npm run dev
```

Проверьте `.env.local`:

```dotenv
NEXT_PUBLIC_API_URL=http://localhost:3030/api/v1
```

| Адрес | Назначение |
| :--- | :--- |
| [localhost:3040](http://localhost:3040) | Веб-панель |
| [localhost:3030/docs](http://localhost:3030/docs) | Swagger; доступен вне `APP_ENV=production` |
| [localhost:3030/api/v1/health](http://localhost:3030/api/v1/health) | Проверка API, PostgreSQL и Redis |

После seed можно войти в организацию `blueprint-log`:

| Роль | Email | Demo-пароль |
| :--- | :--- | :--- |
| Администратор склада | `dmytro.admin@blueprint.com` | `Password123!` |
| Менеджер | `ivan.manager@blueprint.com` | `Password123!` |
| Работник | `stepan.worker@blueprint.com` | `Password123!` |
| Аналитик | `olena.analyst@blueprint.com` | `Password123!` |

Первый маршрут знакомства: **вход → склады → остатки → заказы → задачи → аналитика**. Подтверждение входящего заказа пока не означает фактическое оприходование товара.

### 4. Лендинг — отдельно

От корня репозитория:

```bash
cd landing-BluePrint
npm ci
cp .env.example .env.local
npm run dev
```

Адрес — [localhost:3000](http://localhost:3000). Замените `ADMIN_TOKEN` в `.env.local`: он защищает просмотр заявок через `GET /api/subscribe`. POST сохраняет заявки в `data/emails.json`; комментарии о SMTP в примере окружения не означают, что отправка писем реализована.

## Разработка и проверки

Команды выполняются из соответствующего приложения:

| Задача | Backend | Web |
| :--- | :--- | :--- |
| Разработка | `npm run start:dev` | `npm run dev` |
| Сборка | `npm run build` | `npm run build` |
| Unit-тесты | `npm test -- --runInBand` | `npm test -- --runInBand` |
| Проверка типов | `npx tsc --noEmit --incremental false` | `npm run type-check` |
| Покрытие | `npm run test:cov` | `npm run test:coverage` |
| E2E | `npm run test:e2e -- --runInBand` | Браузерный контур ещё не настроен |
| Миграции | `npm run migration:run` | — |

Backend e2e требуют тестовых PostgreSQL/Redis и подготовленных данных. Не запускайте их на рабочей БД. Backend `npm run lint` содержит `--fix` и изменяет файлы.

**Тесты пока не полностью зелёные.** На момент аудита backend: 110 passed / 15 failed; ошибки — в настройке тестового модуля `TasksService`. Web-тесты дополнительно захватывают локальные `.claude/worktrees`; результаты и отдельный запуск только `src` приведены в [отчёте](docs/PROJECT_AUDIT.md). Это не CI-badge и не гарантия готовности релиза.

При ошибке Git со старым путём `.../.git/worktrees/...` временно используйте `git status --ignore-submodules=all`. В индексе остались локальные worktree-ссылки; их удаление из отслеживания описано в BP-01.

## Путь к рабочему пилоту

1. **Воспроизводимость:** очистить структуру Git, исправить тесты, настроить CI и окружение.
2. **Корректность:** закрыть проверки доступа, транзакции остатков, инвентаризацию, резервирование и сборку.
3. **Устойчивость:** гарантировать идемпотентность sync, подключить offline UI, согласовать real-time.
4. **Эксплуатация:** завершить сотрудников, наблюдаемость, развертывание и приёмочный прогон.
5. **Расширение:** проверить оптимизацию на реальных данных, подключить выбранные интеграции и Android.

Каждый этап разбит на исполнимые задачи в [IMPLEMENTATION_TASKS.md](docs/IMPLEMENTATION_TASKS.md). Начальная точка — **BP-01**, затем задачи по номеру.

## Документация

| Документ | Для чего читать |
| :--- | :--- |
| [Аудит проекта](docs/PROJECT_AUDIT.md) | Ограничения и основания для доработок |
| [Последовательные задачи](docs/IMPLEMENTATION_TASKS.md) | Зависимости и критерии приёмки |
| [Архитектура backend](backend-BluePrint/docs/PROJECT_BACKEND_ARCHITECTURE.md) | Устройство серверных модулей |
| [Спецификация продукта](backend-BluePrint/docs/product_spec.md) | Исходный продуктовый замысел |
| [Архитектура web](web-BluePrint/docs/WEB_ARCHITECTURE.md) | Слои и организация интерфейса |
| [API-интеграция web](web-BluePrint/docs/WEB_API_INTEGRATION.md) | Исходные договорённости по интеграции |
| [Android-архитектура](android-BluePrint/mobile_architecture.md) | План мобильного приложения |
| [Offline для Android](android-BluePrint/offline_sync.md) | Проектирование синхронизации |

Исторические roadmap и спецификации описывают также намерения. При расхождениях ориентируйтесь на код, текущий аудит и актуальные критерии приёмки.

## Вклад в проект

Выберите задачу BP из backlog, укажите её номер в PR и приложите результаты соответствующих проверок. Изменения API сопровождайте обновлением DTO/Swagger и клиентского контракта; изменения схемы — новой миграцией. Для операций с остатками, правами или sync добавляйте регрессионный сценарий, подтверждающий бизнес-инвариант.

## Лицензирование

Единая лицензия всего репозитория пока не определена: у backend указано `UNLICENSED`, у web есть отдельный [LICENSE](web-BluePrint/LICENSE). Корневой MIT-лицензии нет. Не трактуйте лицензию одного компонента как разрешение на использование всей платформы.
