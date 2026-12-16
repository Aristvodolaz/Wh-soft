# 02. Системная архитектура

## Компоненты и стек (версии из `package.json`)

| Компонент | Стек | Версии |
| :--- | :--- | :--- |
| Backend API | NestJS, TypeORM, pg, ioredis, Socket.IO (`@nestjs/websockets`), Passport JWT, bcryptjs, class-validator, `@nestjs/throttler`, `@nestjs/event-emitter`, `@nestjs/typeorm` | `@nestjs/core ^10.3.0`, `typeorm ^0.3.20`, `pg ^8.11.5`, `ioredis ^5.3.2`, `@nestjs/websockets ^10.4.22`, TypeScript `^5.4.5`, Node `22.14.0` (engines) |
| Web | Next.js App Router, React, TanStack Query, Zustand, react-hook-form, zod, recharts, socket.io-client, Tailwind | `next 14.2.29`, `react ^18.3.1`, `@tanstack/react-query ^5.40.0`, `zustand ^4.5.4`, `tailwindcss ^3.4.4`, Jest `^30.3.0` |
| Landing | Next.js, React, Tailwind, `@fontsource` (Manrope, Exo 2) | `next ^16.5.1`, `react ^19.3.1` |
| Android | Jetpack Compose, OkHttp, kotlinx-serialization, zxing-android-embedded | Compose BOM, `okhttp 4.12.0`, `kotlinx-serialization-json 1.9.0`, `zxing-android-embedded 4.3.0`, `coroutines 1.10.2` |
| Данные | PostgreSQL 16, Redis 7 | из `docker-compose.yml` и CI |

## Схема взаимодействия (как есть)

```mermaid
flowchart LR
  subgraph Clients
    WEB[Web Next.js 14<br/>operator panel]
    AND[Android Compose<br/>TSD / phone, untracked]
    LND[Landing Next.js 16<br/>lead form]
  end
  subgraph Backend[NestJS monolith :3030]
    REST[REST /api/v1<br/>12 controllers]
    WS[Socket.IO gateway]
    EB[EventEmitter bus<br/>in-process]
    OUT[(domain_outbox)]
    SVC[Application services<br/>stock-move, receive, pick, ship, claim]
  end
  PG[(PostgreSQL 16)]
  RD[(Redis 7<br/>throttler storage)]
  WEB -->|JWT Bearer| REST
  AND -->|JWT / PIN login| REST
  WEB -.->|auth.token| WS
  REST --> SVC
  SVC -->|SELECT ... FOR UPDATE| PG
  SVC --> OUT
  OUT -.->|poll / read| WS
  SVC --> EB
  REST --> RD
  LND -->|POST /api/subscribe| LFS[(data/leads/*.json)]
```

Наблюдения по схеме:

- Модульный монолит: один процесс API, один PostgreSQL, один Redis (только для throttler). Миграции — TypeORM CLI.
- Внутрипроцессный `EventEmitter` публикует события (`inventory.moved`, `order.shipped` и др.). Это не брокер: при падении процесса сообщения теряются, кроме тех, что записаны в `domain_outbox` в той же транзакции (`event-outbox.ts`). Читатель outbox в каждом процессе не проверен на нескольких репликах.
- Web и Android ходят в один REST API. Лендинг — отдельное Next-приложение, не связано с API WMS.
- Offline-очередь в web (`shared/lib/offline/`) описана, но в рабочих экранах не подключена (по README и аудиту); Android использует SharedPreferences и не имеет локальной БД.

## Архитектурный стиль

- Backend: слои `domain` / `application` / `infrastructure` / `interface` внутри модулей, но часть бизнес-логики — SQL-функции в `application/services/*.ts` (`stock-move.ts`, `receive-stock.ts`, `fulfill-stock.ts`, `order-commands.ts`, `task-lifecycle.ts`), принимающие `sql` с `query`. Это осознанное решение для транзакций, но граница между сервисом и репозиторием размыта.
- Транзакции через `DataSource.transaction`. Блокировки — `SELECT … FOR UPDATE`, очередь задач — `FOR UPDATE SKIP LOCKED`.
- Авторизация: JWT (access + refresh), роли `SUPER_ADMIN`, `WAREHOUSE_ADMIN`, `MANAGER`, `WORKER`, `ANALYST` через `@Roles` и `RolesGuard` на каждом контроллере. Tenant берётся из токена (`user.tenantId`).

## Развёртывание (как описано и как есть)

- `backend-BluePrint/docker-compose.yml`: сервисы `api`, `postgres`, `redis`. Образ API — `Dockerfile` (multi-stage, **`node:20-alpine`**, `USER nestjs`, HEALTHCHECK на `/api/health/live`).
- `backend-BluePrint/k8s/`: `deployment.yaml` (2 реплики, образ `wms-platform/api:GIT_SHA`, `envFrom` секрета, liveness/readiness на `/api/health/live` и `/api/health/ready`, аннотация Prometheus `/api/metrics`), `service.yaml`, `configmap.yaml`. Образ, кластер и секреты не проверялись.
- Лендинг: PM2 (`ecosystem.config.js`, `instances: max`, `next start`).
- Web: `next build`; способ деплоя не описан в репозитории.
- CI (`.github/workflows/ci.yml`): backend (tsc, eslint без `--fix`, jest, build), web (type-check, `next lint`, `npm test`, build), landing (tsc, build), backend-e2e (Postgres 16 и Redis 7 сервисы, `migration:run`, `test:e2e`).

## Что не подтверждено

- Работа Docker-образа и HEALTHCHECK (Docker недоступен в среде аудита).
- Работоспособность web-сборки в CI: локально `tsc` проходит, `next build` и `next lint` не запускались.
- Миграции 014–021 не применялись на PostgreSQL в этом прогоне.
