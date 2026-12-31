# «Инвентум»: описание программы

Для эксперта фонда, разработчика и технического специалиста клиента. Состояние на 31.12.2026, ревизия `5dcfabdc`.

## Что это

Система управления складом (WMS). Ведёт приёмку, размещение, хранение по ячейкам, отбор, отгрузку и пересчёт. Сверх учёта считает прогноз пополнения, размещение товара, загрузку людей и укладку в машину. Ставится на сервер клиента и работает без интернета.

Модулей ИИ-помощника ИВА в этой ревизии нет, они ведутся отдельно.

## Части

| Часть | Технологии | Каталог |
|---|---|---|
| Сервер (API) | Node.js 22, NestJS 10, TypeORM | `backend-BluePrint` |
| Веб-панель | Next.js 15, React 18 | `web-BluePrint` |
| Терминал | Android 8 и новее, Kotlin, Compose | `android-BluePrint` |
| База | PostgreSQL 16 | 54 миграции, 41 таблица |
| Счётчики запросов | Redis 7 | данных клиента в нём нет |
| Сайт | Next.js 16 | `landing-BluePrint`, клиенту не ставится |

```
браузер ──HTTPS──┐
терминал ─HTTPS──┤ proxy (Caddy) ──> web
учётная система ─┘       └────────> api ──> PostgreSQL
                                     └────> Redis
                        backup ──> копии на диске и второй машине
```

## Модули сервера

| Модуль | За что отвечает |
|---|---|
| `auth` | Вход по паролю и PIN, второй фактор, сеансы |
| `employees` | Сотрудники, роли, доступ к складам |
| `organization` | Организации, пробный период, тарифы, лицензии |
| `warehouse` | Склады, зоны, ячейки и их пределы |
| `inventory` | Остатки, партии, приёмка, перемещение, пересчёт, журнал движений |
| `orders` | Заказы, бронь, отбор, отгрузка, ошибки комплектации |
| `tasks` | Задания, права на них, проводка при завершении |
| `sync` | Обмен с терминалом |
| `optimization` | Прогноз, слоттинг, персонал, погрузка: [ALGORITHMS.md](ALGORITHMS.md) |
| `analytics` | Показатели и отчёты: [формулы](../implementation/KPI_DEFINITIONS.md) |
| `integration` | API для внешних систем: [описание](../integration/API.md) |

## Данные

- Структура меняется только миграциями. Автоматического изменения таблиц в рабочем режиме нет.
- Каждое изменение остатка записывается в журнал движений в той же операции.
- Правила, которые нельзя нарушить ни одним путём, повторены в самой базе: пределы ячейки ([1710000000090-CellCapacityGuard.ts](../../backend-BluePrint/src/infrastructure/database/migrations/1710000000090-CellCapacityGuard.ts), [1710000000130-CellDimensions.ts](../../backend-BluePrint/src/infrastructure/database/migrations/1710000000130-CellDimensions.ts)), пределы тарифа ([1710000000065-PlanLimits.ts](../../backend-BluePrint/src/infrastructure/database/migrations/1710000000065-PlanLimits.ts)), отбор не больше брони.
- Повтор команды не удваивает результат: у команды есть номер, а сервер помнит выполненные.

## Изоляция организаций

Две ступени.

1. Приложение добавляет организацию в каждый запрос.
2. База сама не показывает чужие строки (row-level security): [1710000000070-TenantRowLevelSecurity.ts](../../backend-BluePrint/src/infrastructure/database/migrations/1710000000070-TenantRowLevelSecurity.ts). Проверено 31.12.2026 на чистой базе: защита принудительно включена на 38 таблицах из 41. Оставшиеся три — `platform_admins`, `platform_audit_log`, `typeorm_migrations` — не принадлежат организациям.

Организация передаётся базе вместе с запросом: [tenant-client.ts:24](../../backend-BluePrint/src/infrastructure/database/tenant-client.ts#L24). Рабочий сервер откажется стартовать, если его роль базы обходит защиту: [database-role.ts:9](../../backend-BluePrint/src/infrastructure/database/database-role.ts#L9).

**Граница защиты.** Она закрывает ошибки в запросах приложения. Тот, кто может выполнить любой SQL от роли сервера, может включить системный режим.

## Доступ

Каждый запрос по очереди проходит четыре проверки: частота, вход, подписка, права и склад. Подключены в [app.module.ts:14](../../backend-BluePrint/src/app.module.ts#L14). Подробно: [SECURITY_REPORT.md](SECURITY_REPORT.md).

## События

1. Событие пишется в таблицу `domain_outbox` в той же операции, что и изменение: [event-outbox.ts](../../backend-BluePrint/src/infrastructure/event-bus/event-outbox.ts). Операция отменилась — события нет.
2. Фоновая служба отправляет их раз в секунду, при ошибке повторяет с растущей паузой: [outbox-worker.service.ts](../../backend-BluePrint/src/infrastructure/event-bus/outbox-worker.service.ts).
3. Об изменении остатков, заданий и заказов сообщает сама база ([1710000000085-RowChangeNotify.ts](../../backend-BluePrint/src/infrastructure/database/migrations/1710000000085-RowChangeNotify.ts)). Поэтому экран обновляется, даже если запись сделал другой процесс: [row-change-listener.ts](../../backend-BluePrint/src/infrastructure/websocket/row-change-listener.ts).
4. Браузер получает события своей организации и открытых ему складов: [websocket.gateway.ts](../../backend-BluePrint/src/infrastructure/websocket/websocket.gateway.ts).

## Терминал

- Задания, коды товаров и остатки нужных ячеек лежат в локальной базе: [SqliteLocalStore.kt](../../android-BluePrint/app/src/main/java/com/wmsplatform/offline/SqliteLocalStore.kt).
- Действия без связи встают в очередь. Отправка идёт пакетами до 50, порядок сохраняется: [SyncEngine.kt:92](../../android-BluePrint/app/src/main/java/com/wmsplatform/offline/SyncEngine.kt#L92).
- Сервер выполняет каждую операцию один раз, даже если пакет пришёл дважды: [sync-ledger.ts:37](../../backend-BluePrint/src/modules/sync/application/services/sync-ledger.ts#L37).
- Отказ сервера виден работнику текстом. Остаток на сервере при отказе не меняется.
- Пока действия одного работника не отправлены, другой на этом терминале войти не может: [OfflineOwnership.kt](../../android-BluePrint/app/src/main/java/com/wmsplatform/offline/OfflineOwnership.kt).
- Сканеры Zebra, Honeywell, Urovo и режим клавиатуры: [HardwareScannerAdapters.kt](../../android-BluePrint/app/src/main/java/com/wmsplatform/scanner/HardwareScannerAdapters.kt). **На настоящих терминалах не испытано.**

## Несколько процессов

Сервер запускает несколько процессов API (`APP_WORKERS`): [workers.ts](../../backend-BluePrint/src/workers.ts). Фоновые службы защищены блокировкой в базе: лишних заданий на пополнение не появляется.

## Поставка

Клиент получает каталоги `backend-BluePrint` и `web-BluePrint` и запускает Docker Compose. Служб семь: `postgres`, `redis`, `migrate`, `api`, `web`, `proxy`, `backup`. Наружу открыты порты 80 и 443. Установка, копии, обновление, откат: [ONPREM_DEPLOYMENT.md](ONPREM_DEPLOYMENT.md). Файлы Kubernetes лежат в `backend-BluePrint/k8s`, **их запуск не проверялся**.

Клиент получает исходный код. Что из этого следует для защиты лицензии: [LICENSING.md](LICENSING.md#6-что-защита-останавливает-а-что-нет).

## Автоматические проверки

При каждой отправке кода запускаются семь задач ([ci.yml](../../.github/workflows/ci.yml)): сервер, веб, сайт, сервер с настоящей базой и HTTP, установка в Docker, обновление в Docker, дизайн-токены. Приложение Android в CI **не собирается**: его проверяют вручную.

## Известные ограничения

- Списки в вебе показывают до 2 000 строк.
- Занятость ячейки (`isOccupied`, карта, показатели) вычисляется по остаткам в момент запроса. Прежняя колонка `cells.is_occupied` не читается и не пишется; в базах клиентов в ней старые значения.
- Непрерывного архива журнала базы нет: при потере сервера теряется работа до 6 часов.
- Часовой пояс задаётся для организации, а не для отдельного склада.
- API внешнего обмена принимает только целые количества.

Полный список долгов: [MASTER_CHECKLIST.md](MASTER_CHECKLIST.md#долги-найденные-при-проверке).
