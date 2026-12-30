# Соответствие «Инвентума» бизнес-плану на 25 декабря 2026 года

Заменяет `BUSINESS_PLAN_COMPLIANCE_2026-12-21.md`. Нумерация 31 требования прежняя.

**Итог: 20 выполнено, 10 частично, 1 заблокировано.** Это не процент готовности к продаже: пункты неравноценны.

- **Выполнено** — путь работает целиком и проверен на PostgreSQL, через HTTP или в браузере, а не только unit-тестом.
- **Частично** — часть пути отсутствует либо не проверена там, где требуется.
- **Заблокировано** — нужны техника или данные клиента.

## Матрица

| № | Требование | Статус | Где в коде | Чем проверено, что осталось |
|---:|---|---|---|---|
| 1 | Пароль и PIN, пять ролей | **выполнено** | Вход, роли, блокировка после неудачных попыток. [auth.service.ts](../backend-BluePrint/src/modules/auth/application/services/auth.service.ts) | Unit, e2e, HTTP-сценарий под ролями MANAGER и WORKER. С 30.12 доступ сотрудника к складам виден и меняется на экране «Сотрудники» ([warehouse-scope](../backend-BluePrint/src/shared/guards/warehouse-scope.pg.spec.ts), браузер); новый сотрудник, созданный администратором без ограничений, по-прежнему видит все склады, пока доступ не сузят. Замечание: `MOBILE_PIN_EXPIRES_IN` читается, но не применяется, сеанс по PIN живёт столько же, сколько обычный. |
| 2 | Полная изоляция организаций, PostgreSQL RLS | **выполнено** | Политики на 41 таблице, `FORCE`, API работает обычной ролью: [миграция 070](../backend-BluePrint/src/infrastructure/database/migrations/1710000000070-TenantRowLevelSecurity.ts) | [tenant-rls](../backend-BluePrint/src/infrastructure/database/tenant-rls.migrated.pg.spec.ts): прямые запросы к БД мимо API. Граница: RLS защищает от ошибок в запросах приложения; тот, кто выполняет произвольный SQL от роли API, может включить системный режим. |
| 3 | Склад: зоны, ряды, стеллажи, ячейки; вес и объём | **выполнено** | [warehouse.service.ts](../backend-BluePrint/src/modules/warehouse/application/services/warehouse.service.ts) | PG и e2e. |
| 4 | Интерактивная карта каждой ячейки с живой занятостью | **выполнено** | Событие из триггера БД при любой записи: [миграция 085](../backend-BluePrint/src/infrastructure/database/migrations/1710000000085-RowChangeNotify.ts), [cell-map.tsx](../web-BluePrint/src/widgets/warehouse/cell-map.tsx) | Браузер: карта обновляется за 0,65–0,94 с, после перезапуска API восстанавливается сама. На плане реального склада не проверено. |
| 5 | Приёмка со штрихкодом, партией, сроком и серией | **выполнено** | [receive-stock.ts](../backend-BluePrint/src/modules/inventory/application/services/receive-stock.ts) | [warehouse-flow](../backend-BluePrint/src/modules/orders/application/services/warehouse-flow.migrated.pg.spec.ts), HTTP-сценарий. Ограничение: строка поставки принимается один раз, несколько партий требуют нескольких строк. Работа на устройстве — п. 13. |
| 6 | FIFO/FEFO и маршрутный LIFO | **выполнено** | [order-reserve.ts](../backend-BluePrint/src/modules/orders/application/services/order-reserve.ts), [guillotine-packer.ts](../backend-BluePrint/src/modules/optimization/domain/loading/guillotine-packer.ts) | [warehouse-flow](../backend-BluePrint/src/modules/orders/application/services/warehouse-flow.migrated.pg.spec.ts), [invariants.spec.ts](../backend-BluePrint/src/modules/optimization/domain/loading/__tests__/invariants.spec.ts). Нужно решение: просроченная партия сейчас тоже резервируется. |
| 7 | Инвентаризация с фиксацией расхождений | **выполнено** | Ведомость, пересчёт, закрытие с корректировкой: [stock-count.service.ts](../backend-BluePrint/src/modules/inventory/application/services/stock-count.service.ts) | [warehouse-flow](../backend-BluePrint/src/modules/orders/application/services/warehouse-flow.migrated.pg.spec.ts), HTTP-сценарий. |
| 8 | История движения товара с фильтрами | **выполнено** | Дата, сотрудник, товар, зона, операция: [movement-history.tsx](../web-BluePrint/src/widgets/inventory/movement-history.tsx) | [warehouse-flow](../backend-BluePrint/src/modules/orders/application/services/warehouse-flow.migrated.pg.spec.ts), браузер. |
| 9 | Заказы: резерв, отбор, частичная и полная отгрузка | **выполнено** | [fulfill-stock.ts](../backend-BluePrint/src/modules/orders/application/services/fulfill-stock.ts) | [warehouse-flow](../backend-BluePrint/src/modules/orders/application/services/warehouse-flow.migrated.pg.spec.ts): повторы, гонки, обрыв на середине, чужой резерв, две организации. |
| 10 | Автозадания на приёмку, размещение, отбор, перемещение, отгрузку | **выполнено** | [order-tasks.ts](../backend-BluePrint/src/modules/tasks/application/services/order-tasks.ts) | [warehouse-flow](../backend-BluePrint/src/modules/orders/application/services/warehouse-flow.migrated.pg.spec.ts), [terminal-flow](../backend-BluePrint/src/modules/sync/application/services/terminal-flow.migrated.pg.spec.ts). Заказам, подтверждённым до обновления, задания не создаются. |
| 11 | Статусы заказов и заданий в реальном времени | **выполнено** | События из БД по заданиям и заказам, в том числе от операций ТСД: [row-change-listener.ts](../backend-BluePrint/src/infrastructure/websocket/row-change-listener.ts) | PG-тест; два процесса API: изменение в одном видно клиенту другого за 0,2–0,5 с. Доступ открытого канала перепроверяется раз в минуту. |
| 12 | Android: PIN, личные задания, начало и завершение | **частично** | [OfflineTaskController.kt](../android-BluePrint/app/src/main/java/com/wmsplatform/data/OfflineTaskController.kt) | JVM-тесты, сборка APK. Экраны на устройстве не запускались. |
| 13 | Сканирование в каждой складской операции | **частично** | Все типы заданий, включая погрузку: [OfflineScan.kt](../android-BluePrint/app/src/main/java/com/wmsplatform/data/OfflineScan.kt), [task-posting.ts](../backend-BluePrint/src/modules/tasks/application/services/task-posting.ts) | Протокол терминала на PG: скан проводится ровно один раз. Не проверено на устройстве. Быстрый скан вне задания без связи не работает. |
| 14 | Android без связи: SQLite, очередь, синхронизация | **частично** | [SyncEngine.kt](../android-BluePrint/app/src/main/java/com/wmsplatform/offline/SyncEngine.kt), [OfflineOwnership.kt](../android-BluePrint/app/src/main/java/com/wmsplatform/offline/OfflineOwnership.kt) | JVM: повтор, конфликт, перезапуск, смена пользователя, имитация 9 ч. **8 часов и 30 секунд на устройстве не измерены**, тест SQLite на устройстве не запускался. |
| 15 | Zebra, Honeywell, Urovo | **заблокировано** | [HardwareScannerAdapters.kt](../android-BluePrint/app/src/main/java/com/wmsplatform/scanner/HardwareScannerAdapters.kt) | Unit-тесты адаптеров проходят. Нужны сами устройства, сценарий ниже. |
| 16 | Контрастный интерфейс ТСД | **частично** | Compose-тема | Тест контрастности. Нужна проверка на устройстве: перчатки, яркий свет. |
| 17 | Прогноз с подбором α, сезонностью и датой обнуления | **выполнено** | [holt-winters.ts](../backend-BluePrint/src/modules/optimization/domain/forecasting/holt-winters.ts) | Unit; 1 500 рядов дают тот же результат после ускорения. Точность на данных клиента неизвестна. |
| 18 | Загрузка и очистка 90-дневной истории спроса | **выполнено** | [demand-history.service.ts](../backend-BluePrint/src/modules/optimization/application/services/demand-history.service.ts) | PG, браузер, файл 450 000 строк. На выгрузке клиента не проверено. |
| 19 | Автоматические задания на пополнение | **выполнено** | [replenishment.service.ts](../backend-BluePrint/src/modules/optimization/application/services/replenishment.service.ts) | HTTP: два процесса API создают ровно одно задание, его завершение даёт одно перемещение. Включается `REPLENISHMENT_AUTO_ENABLED=1`. |
| 20 | ABC/XYZ и подбор ячейки | **выполнено** | [slotting.service.ts](../backend-BluePrint/src/modules/optimization/application/services/slotting.service.ts) | PG, до 5 000 SKU. |
| 21 | Жёсткие физические ограничения и панель рекомендаций | **частично** | Встречные перемещения идут цепочкой заданий через свободную ячейку: [slotting-chain.ts](../backend-BluePrint/src/modules/optimization/application/services/slotting-chain.ts) | PG и HTTP. Бизнес-план требует блокировку **на уровне СУБД**; сейчас вес и объём проверяет сервер внутри транзакции, ограничения в БД нет. |
| 22 | Прогноз загрузки персонала | **выполнено** | [workforce.service.ts](../backend-BluePrint/src/modules/optimization/application/services/workforce.service.ts) | Unit, PG. С 30.12 сутки считаются по поясу организации, как в отчётах: [тест](../backend-BluePrint/src/shared/database/local-day.migrated.pg.spec.ts). Пояс задаётся при активации и меняется в `/admin`; до 30.12 панель всегда записывала `UTC`. Пояс отдельного склада не учитывается. |
| 23 | Живая панель загрузки, рейтинг, предупреждения | **выполнено** | [live.ts](../backend-BluePrint/src/modules/optimization/domain/workforce/live.ts) | Unit, PG, браузер. |
| 24 | 3D-укладка: 6 ориентаций, вес, центр тяжести, оси, маршрут | **выполнено** | [guillotine-packer.ts](../backend-BluePrint/src/modules/optimization/domain/loading/guillotine-packer.ts) | Проверка инвариантов; 50 мест за 25 мс (p95). |
| 25 | Справочник транспорта и инструкция погрузки на Android | **частично** | [loading.service.ts](../backend-BluePrint/src/modules/optimization/application/services/loading.service.ts) | HTTP: задание создано, схема дошла до терминала, задание завершено. Экран на устройстве не проверен; погрузка не меняет статус заказов. |
| 26 | KPI склада и панели трёх направлений | **выполнено** | [analytics.service.ts](../backend-BluePrint/src/modules/analytics/application/services/analytics.service.ts) | PG, браузер. Пересорт, найденный после отгрузки, система не фиксирует. |
| 27 | Экспорт отчётов XLSX, PDF, CSV | **выполнено** | PDF собирается без печати браузера: [report-pdf.ts](../web-BluePrint/src/features/analytics/lib/report-pdf.ts), [reports.service.ts](../backend-BluePrint/src/modules/analytics/application/services/reports.service.ts) | 50 000 строк, кириллица, фильтр, отчёт KPI, права. Формата `.xls` нет. |
| 28 | Развёртывание Docker/Linux у клиента | **частично** | [docker-compose.yml](../backend-BluePrint/docker-compose.yml), [установка](development/ONPREM_INSTALL.md), [порядок обновления](development/ONPREM_UPGRADE.md) | Установка с нуля на Linux: [прогон CI](https://github.com/Aristvodolaz/Wh-soft/actions/runs/51830164076) (HTTPS, вход, веб-сокет, данные, копия, восстановление, перезапуск). Обновление с версии `main` и откат на копию: [прогон CI](https://github.com/Aristvodolaz/Wh-soft/actions/runs/52745095528). На базе клиента не проверено. Вторая копия уходит в сетевой каталог, если задан `BACKUP_COPY_DIR`; на настоящем NFS или SMB не проверено. |
| 29 | Целевые показатели таблицы 1 | **частично** | [Протокол 25.12](MEASUREMENTS_2026-12-25.md) | REST p95 220–279 мс на свободном процессоре (под посторонней нагрузкой до 439 мс), экраны до 1,35 с, 50 сессий, укладка: достигнуто на стенде. 8 часов и 30 секунд на терминале не измерены. |
| 30 | Пилот и тарифы | **частично** | 30 дней, только чтение после срока, лимиты складов, пользователей и модулей: [plan.ts](../backend-BluePrint/src/modules/organization/domain/plan.ts) | [plan-limits](../backend-BluePrint/src/modules/organization/application/plan-limits.migrated.pg.spec.ts). Нет оплаты и лицензий. Лендинг ещё обещает три месяца. |
| 31 | Открытый API и обмен с внешними системами | **частично** | [Описание API](integration/API.md), [integration.service.ts](../backend-BluePrint/src/modules/integration/integration.service.ts) | Контрактный тест [integration](../backend-BluePrint/src/modules/integration/integration.migrated.pg.spec.ts). Готовых коннекторов к 1С, Wildberries, Ozon и СДЭК нет, экран говорит об этом прямо. |

## Проверки

Проверен состав ветки без модулей ИВА, в отдельной копии, на пустых базах PostgreSQL 16.14. Модули ИВА ведёт отдельная работа, в эту ветку они не входят.

| Проверка | Результат |
|---|---|
| Сервер: проверка типов, сборка | без ошибок |
| Сервер: unit-тесты | 812 прошли |
| Сервер: тесты на PostgreSQL | 167 прошли |
| Сервер: e2e через HTTP | 119 прошли |
| Веб: проверка типов, рабочая сборка, тесты | без ошибок, 351 прошёл |
| Android: сборка APK, JVM-тесты | успешно, 128 прошли |
| HTTP под обычной ролью БД с RLS | 32 проверки складского пути, 16 проверок пополнения в двух процессах API |
| Учебное восстановление копии | 141 проверка, 0 расхождений |

HTTP-сценарии и замеры выполнены на полной рабочей копии, вместе с модулями ИВА.
ESLint исправлен, все задачи CI проходят.

## Что мешает пилоту

1. **Терминал не проверен на устройстве** (п. 12–16, 25). Нужны Zebra, Honeywell или Urovo и рабочая смена.
2. **Обновление на базе клиента не проверено** (п. 28). На демонстрационных данных проходит в CI вместе с откатом. Заказы в работе нужно закрыть до обновления, а после него провести инвентаризацию: старая версия не списывала остаток при отгрузке. Сначала пройдите `development/ONPREM_UPGRADE.md` на копии.
3. **Для копий базы нужно место на другой машине** (п. 28). Отправка готова: подключите сетевой каталог и укажите `BACKUP_COPY_DIR`, [как настроить](development/ONPREM_INSTALL.md). Без этого копии остаются на том же диске.
4. **Скорость на сервере клиента не измерена** (п. 29). Цель достигнута на стенде и при четырёх процессах API.
5. **Точность прогноза на данных клиента неизвестна** (п. 17–19). Нужна выгрузка за 90 дней.

## Решения, которые нужны от владельца

| Вопрос | Как работает сейчас |
|---|---|
| Резервировать ли партию с истёкшим сроком годности? | Резервируется, причём FEFO берёт её первой |
| Может ли кладовщик отгружать? | Нет, задание «Отгрузка» получает роль с правом списания |
| Принимать ли одну строку поставки несколькими партиями? | Нет, на каждую партию нужна своя строка |
| Кому назначать пересчёт? | Назначить можно любому, провести — только роли с правом корректировки |
| Нужна ли блокировка перегруза ячейки в самой БД? | Проверяет сервер в транзакции |

## Сценарий проверки на терминале

Нужны: терминал, стенд с API, по одному заданию каждого типа.

1. Профиль DataWedge: Intent `com.wmsplatform.SCAN_ACTION`, Broadcast, вывод клавиатурой выключен. Honeywell передаёт код в поле `data`, Urovo — в `barcode_string`.
2. EAN-13, QR и GS1: одно нажатие даёт одно событие, в том числе после сворачивания приложения. Enter от сканера в режиме клавиатуры не нажимает кнопку на экране.
3. Авиарежим: начать и завершить задание, закрыть приложение принудительно, открыть снова, включить связь. Операция проводится один раз не позднее 30 с. Повторить с выключенным на 30 минут экраном.
4. Отменить задание на сервере, завершить его на терминале без связи. Появляется карточка «Отклонено».
5. Выполнить по одному заданию каждого типа, включая погрузку, с неверным товаром, неверной ячейкой и повторным сканом.
6. Рабочая смена 8 часов без связи и без повторного входа. Записать число операций, расход заряда, время синхронизации.
7. Тест хранилища на устройстве: `gradlew connectedDebugAndroidTest`.
