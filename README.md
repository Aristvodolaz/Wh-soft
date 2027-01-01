<div align="center">

<img src="design-system/brand/logo/inventum-symbol.svg" width="76" alt="">

# Инвентум · WMS

**Управление складом от приёмки товара до загрузки машины**

Веб-панель для руководителя смены · Android-приложение для кладовщика · API для учётной системы

[Быстрый запуск](#быстрый-запуск) · [Демо](#первый-заказ) · [Swagger](#swagger-и-интеграции) · [Архитектура](#архитектура) · [Установка у клиента](docs/business-plan/ONPREM_DEPLOYMENT.md) · [Документация](docs/business-plan/README.md)

</div>

---

В ячейке **A-01-01** лежат **24** ноутбука. Два уже в резерве. Сколько можно обещать следующему покупателю? Кто собирает заказ и где найти нужный товар?

«Инвентум» связывает остатки, резервы, заказы и задания сотрудников. Менеджер видит **22 доступные единицы**, кладовщик получает адрес для отбора, а руководитель смены может проверить результат по журналу движений. Этот пример можно [повторить на демоданных](#первый-заказ).

## Работа на складе

| Этап | Что делает команда | Что учитывает система |
| --- | --- | --- |
| Приёмка | Сверяет поставку и регистрирует товар | Артикул, штрихкод, количество и партию |
| Размещение | Выбирает зону и ячейку, подтверждает адрес | Габариты, вес и вместимость ячейки |
| Хранение | Перемещает товар, проводит пересчёт, разбирает расхождения | Остаток по адресам, резерв и историю движений |
| Сборка | Резервирует позиции заказа и выдаёт задания на отбор | Доступные партии, исполнителя и фактически отобранное количество |
| Отгрузка | Планирует укладку в кузов и подтверждает отгрузку | Очерёдность выгрузки, массу, нагрузку на оси и списание товара |

**Руководитель смены** может оценить загрузку сотрудников и потребность в людях. **Аналитик** видит ABC/XYZ-классы товаров, рекомендации по размещению и прогноз пополнения ячеек. [Описание алгоритмов](docs/business-plan/ALGORITHMS.md) и [формулы KPI](docs/implementation/KPI_DEFINITIONS.md) объясняют, на каких данных основаны расчёты.

**Кладовщик** работает с заданиями на Android-терминале сбора данных (ТСД). При потере связи приложение сохраняет доступные операции в локальную очередь и отправляет их после восстановления сети. [Программа полевых испытаний](docs/business-plan/ANDROID_FIELD_TESTS.md) описывает проверку сканеров, конфликтов и работы в течение смены.

<details>
<summary><strong>Упрощённый режим MICRO</strong> · посмотреть интерфейс на компьютере и телефоне</summary>

Для небольшого склада есть отдельный интерфейс с товарами, приходом, расходом и историей. На скриншотах один товар с начальным остатком 10 единиц. После прихода 5 и расхода 3 в каталоге остаётся 12.

<p align="center">
  <img src="docs/implementation/adaptive-platform/micro-evidence/home-1440.png" width="76%" alt="Главная MICRO с тремя операциями по товару">
  <img src="docs/implementation/adaptive-platform/micro-evidence/products-390.png" width="20.6%" alt="Мобильный каталог MICRO с остатком 12 штук">
</p>

</details>

## Быстрый запуск

Локальное демо рассчитано на **PowerShell**, [Node.js 22.14.0](.nvmrc), npm 10.9.2 и Docker с Linux-контейнерами. В Docker запускаются только PostgreSQL и Redis. API и веб-панель работают в двух терминалах. Для установки на сервере используйте [инструкцию Docker Compose](docs/business-plan/ONPREM_DEPLOYMENT.md).

### 1. Подготовить локальную базу

Для новой копии проекта выберите ветку с этой версией README.

```powershell
git clone --branch fix/admin-modal-padding https://github.com/Aristvodolaz/Wh-soft.git
Set-Location Wh-soft
```

В первом терминале из корня проекта установите зависимости API. Команды ниже рассчитаны на первый запуск со свободными портами 5432, 6379, 3030 и 3040. Они создают локальный файл окружения со случайными паролями. Если `.env` уже есть, сначала сверьте настройки с [шаблоном](backend-BluePrint/.env.example).

```powershell
Set-Location backend-BluePrint
npm ci
```

```powershell
function New-InventumSecret {
    node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
}

$env:POSTGRES_PASSWORD = New-InventumSecret
@"
APP_ENV=development
APP_HOST=127.0.0.1
APP_PORT=3030
APP_CORS_ORIGIN=http://localhost:3040
DB_HOST=127.0.0.1
DB_PORT=5432
DB_USER=inventum_demo
DB_PASSWORD=$env:POSTGRES_PASSWORD
DB_NAME=inventum_demo
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
JWT_SECRET=$(New-InventumSecret)
JWT_REFRESH_SECRET=$(New-InventumSecret)
SEED_ADMIN_PASSWORD=$(New-InventumSecret)
"@ | Out-File -FilePath .env -Encoding ascii -NoClobber -ErrorAction Stop

docker run -d --name inventum-pg -p 127.0.0.1:5432:5432 -e POSTGRES_USER=inventum_demo -e POSTGRES_DB=inventum_demo -e POSTGRES_PASSWORD postgres:16-alpine
Remove-Item Env:POSTGRES_PASSWORD
docker run -d --name inventum-redis -p 127.0.0.1:6379:6379 redis:7-alpine
docker exec inventum-pg pg_isready -U inventum_demo -d inventum_demo -h 127.0.0.1
```

### 2. Запустить API

Когда последняя команда вернёт `accepting connections`, выполните в том же терминале следующие команды. Если база ещё запускается, повторите `docker exec` через несколько секунд.

```powershell
npm run migration:run
npm run db:seed
npm run start:dev
```

[Проверка готовности API](http://localhost:3030/api/health/ready) должна вернуть HTTP 200 при доступных PostgreSQL и Redis. В режиме разработки доступен [Swagger](http://localhost:3030/docs).

### 3. Открыть веб-панель

Во втором терминале из корня проекта выполните команды ниже. [Шаблон веб-панели](web-BluePrint/.env.example) уже указывает на локальный API.

```powershell
Set-Location web-BluePrint
npm ci
if (!(Test-Path .env.local)) { Copy-Item .env.example .env.local }
npm run dev -- --hostname 127.0.0.1
```

Откройте [localhost:3040/login](http://localhost:3040/login). Используйте имя хоста `localhost` в браузере, как в `APP_CORS_ORIGIN`.

## Первый заказ

Для входа в учебную организацию укажите `blueprint-log`, почту `dmytro.admin@blueprint.com` и пароль `Password123!`. Это публичная учётная запись [демонстрационной базы](backend-BluePrint/src/infrastructure/database/seeds/seed.ts). Используйте её только локально. Переменная `SEED_ADMIN_PASSWORD` задаёт пароль отдельного администратора в организации `wms-demo`.

| Шаг | Что открыть | Что найти |
| --- | --- | --- |
| 1 | [Склады](http://localhost:3040/warehouses) | Склад `CDC-01`, зона хранения `GS-01` |
| 2 | [Остатки](http://localhost:3040/inventory) | Ноутбук `ELEC-001` в ячейке `A-01-01`. Из 24 единиц две зарезервированы |
| 3 | [Заказы](http://localhost:3040/orders) | Заказ `ORD-2026-0003` в сборке. В нём один ноутбук и десять кабелей |
| 4 | [Задания](http://localhost:3040/tasks) | «Сборка ORD-2026-0003» и назначенный исполнитель |

Состав примера задан в [сценарии заполнения склада](backend-BluePrint/src/infrastructure/database/seeds/seed-demo-data.ts).

**Остановка и повторный запуск.** Завершите процессы Node.js сочетанием Ctrl+C и выполните `docker stop inventum-pg inventum-redis`. В следующий раз запустите `docker start inventum-pg inventum-redis`, дождитесь готовности базы и повторите команды запуска API и веб-панели. Для существующей базы повторно генерировать пароли и загружать демоданные не нужно.

## Архитектура

```mermaid
flowchart LR
    Browser["Браузер"] -->|HTTPS| Proxy["Caddy"]
    TSD["Android · ТСД"] -->|HTTPS| Proxy
    ERP["Учётная система"] -->|HTTPS| Proxy
    Proxy --> Web["Next.js · веб-панель"]
    Proxy --> API["NestJS · API"]
    API --> DB[("PostgreSQL 16")]
    API --> Redis[("Redis 7")]
    DB --> Copies["Резервные копии"]
```

Схема показывает установку на сервере клиента. В локальном демо браузер обращается к API напрямую. Складские операции и расчёты выполняются на сервере. PostgreSQL хранит данные организаций, Redis обслуживает счётчики запросов.

| Каталог | Назначение | Стек |
| --- | --- | --- |
| [backend-BluePrint](backend-BluePrint/) | [Модули WMS](backend-BluePrint/src/modules/), API, синхронизация, миграции | NestJS 10, TypeORM, TypeScript |
| [web-BluePrint](web-BluePrint/) | Веб-панель, MICRO, отчёты и управление доступом | Next.js 15, React 18, TanStack Query |
| [android-BluePrint](android-BluePrint/) | Задания, сканирование и очередь операций | Kotlin, Jetpack Compose, WorkManager |
| [design-system](design-system/) | Общие цвета, типографика, отступы и фирменные материалы | DTCG JSON, [правила интерфейса](docs/design-system/DESIGN_GOVERNANCE.md) |
| [landing-BluePrint](landing-BluePrint/) | Отдельный сайт продукта | Next.js 16, React 19 |

### Swagger и интеграции

После запуска API откройте [Swagger UI](http://localhost:3030/docs) для просмотра методов и схем запросов. Для импорта в клиент API используйте [OpenAPI JSON](http://localhost:3030/docs-json). Базовый путь прикладных методов — `/api/v1`. В режиме `production` [регистрация Swagger отключена](backend-BluePrint/src/bootstrap.ts).

Для обмена с учётной системой предусмотрены ключи доступа и журнал запросов. В [справочнике API](docs/integration/API.md) приведены примеры обмена. Адаптер 1С пока [проверен в тестовом режиме](docs/business-plan/INTEGRATIONS.md). Подключение конкретной конфигурации 1С требует отдельной проверки.

### Android

Для сборки нужны JDK 17 и Android SDK 36. Минимальная версия устройства — Android 8 (API 26). Из корня репозитория в PowerShell выполните команды ниже.

```powershell
Set-Location android-BluePrint
.\gradlew.bat :app:assembleDebug :app:testDebugUnitTest
```

[Отладочная сборка](android-BluePrint/app/build.gradle.kts) по умолчанию обращается к машине разработчика из эмулятора через `http://10.0.2.2:3030/api/v1`. В релизной сборке адрес сервера вводят при входе. Нужен HTTPS с сертификатом, которому доверяет терминал.

## Проверки

У приложений собственные зависимости. Выполняйте `npm ci` и команды проверки из соответствующего каталога.

| Каталог | Проверка типов и тесты | Сборка |
| --- | --- | --- |
| `backend-BluePrint` | `npx tsc --noEmit --incremental false` и `npm test -- --runInBand` | `npm run build` |
| `web-BluePrint` | `npm run type-check` и `npm test -- --runInBand` | `npm run build` |
| `landing-BluePrint` | `npx tsc --noEmit` | `npm run build` |

Для серверных unit-тестов в отдельном окне PowerShell задайте `$env:ENV_FILE = '.env.test.example'`, как в [CI](.github/workflows/ci.yml). Интеграционные тесты требуют отдельной базы с суффиксом `_test` и Redis. Подготовка окружения и порядок прогонов описаны в [методике испытаний](docs/business-plan/TEST_METHODOLOGY.md).

## Готовность к пилоту

По [матрице требований от 31.12.2026](docs/business-plan/REQUIREMENTS_MATRIX.md) проверены 22 из 31 требований. Три выполнены частично, ещё шесть ждут испытаний на физических терминалах. Перед пилотом команда и заказчик проверяют следующие условия.

| Что подтвердить | Где зафиксировать результат |
| --- | --- |
| Сканирование, работа без сети в течение смены, синхронизация и погрузка | [Испытания ТСД](docs/business-plan/ANDROID_FIELD_TESTS.md) |
| Точность прогноза на истории реального склада | [Проверка прогноза](docs/business-plan/FORECAST_ACCURACY_REPORT.md) |
| Время ответа и нагрузка на оборудовании заказчика | [Замеры производительности](docs/business-plan/PERFORMANCE_REPORT.md) |
| Доступы, резервное копирование и учебное восстановление | [Безопасность](docs/business-plan/SECURITY_REPORT.md) · [Восстановление](docs/business-plan/BACKUP_RESTORE_REPORT.md) |
| Условия пилота (три календарных месяца) и выдача платной лицензии | [Приёмка пилота](docs/business-plan/PILOT_ACCEPTANCE.md) · [Коммерческая готовность](docs/business-plan/COMMERCIAL_READINESS.md) |

[Реестр задач](docs/business-plan/MASTER_CHECKLIST.md) · [Открытые вопросы](docs/business-plan/REMAINING_BLOCKERS.md) · [Все документы](docs/business-plan/README.md)

## Лицензии

Условия [лицензирования установок «Инвентума»](docs/business-plan/LICENSING.md) описаны отдельно. Общая лицензия на исходный код репозитория не указана. У веб-панели есть [свой файл LICENSE](web-BluePrint/LICENSE), для сервера в [package.json](backend-BluePrint/package.json) указано `UNLICENSED`.
