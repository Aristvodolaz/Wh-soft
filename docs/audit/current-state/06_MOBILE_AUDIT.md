# 06. Аудит мобильного приложения

Источник: `android-BluePrint/` — Gradle-проект с Jetpack Compose (24 Kotlin-файла: 16 в `main`, 8 в `test`; около 4.8 тыс. строк). Важно: по данным `git status` весь Android-код **не отслеживается git**; `README.md` и `docs/PROJECT_AUDIT.md` утверждают, что Android — это три Markdown-документа. Это расхождение задокументировано.

Сборка и тесты не запускались: локально не выполнялись `./gradlew testDebugUnitTest` и `assembleDebug` (нужен Android SDK, в `local.properties` указан путь `C:/Users/G15/AppData/Local/Android/Sdk`, сам SDK не проверялся).

## Технологический стек

- Kotlin, Jetpack Compose (BOM), Material 3, `activity-compose 1.10.1`, `lifecycle-runtime-ktx 2.9.4`, `coroutines-android 1.10.2`.
- Сеть: OkHttp 4.12.0; JSON: kotlinx-serialization 1.9.0.
- Сканирование: `zxing-android-embedded 4.3.0` (камера) и адаптеры аппаратного сканера (`HardwareScannerAdapters.kt`, `HardwareScannerReceiver.kt`) для ТСД.
- Разрешения: `INTERNET`, `CAMERA` (камера не обязательна, `required="false"`).
- Адрес API по умолчанию: `http://10.0.2.2:3030/api/v1` (эмулятор) — для продакшена не настроено.

## Архитектура

- `api/` — `WmsClient` (OkHttp, методы login, loginWithPin, refresh, logout, get task, claim, start, complete, fail) и `ApiContract.kt` (сборка тел запросов и парсинг, валидация PIN 4–8 цифр).
- `data/` — `SessionManager` (жизненный цикл сессии), `SessionStore` (SharedPreferences с шифрованием access/refresh токенов), `ScanController` (разбор штрихкода и вызов `inventory/scan`), `TaskWorkflowController` (переходы задачи).
- `scanner/` — разбор кодов `ScanCodeParser.kt`, адаптеры.
- `ui/` — `LoginScreen`, `TasksScreen`, `TaskExecutionScreen`, `QuickScanScreen`, `CameraScanLauncher`, `Theme`.
- Навигация — простая, без NavHost (проверено по `MainActivity.kt`: экраны переключаются состоянием; не полностью прочитано).

## Соответствие API (бэкенд)

Используемые маршруты совпадают с контроллерами: `POST /auth/login`, `/auth/mobile-pin`, `/auth/refresh`, `/auth/logout`, `GET /tasks/my`, `GET /tasks/:id`, `POST /tasks/:id/claim|start|complete|fail`, `GET /inventory/scan?barcode&warehouseId`.

Не покрыто Android-клиентом: приёмка, заказы, отбор, перемещение, инвентаризация, создание товаров, sync push/pull, аналитика.

## Ответы на вопросы запроса

- **Может ли предприниматель без ТСД пользоваться приложением?** Частично: телефон со сканированием камерой (`zxing`) — да, но функций для предпринимателя (товар, приёмка, списание без задания) в приложении нет: только задачи и скан.
- **Создать товар с телефона?** Нет.
- **Принять товар за несколько действий?** Нет: приёмка в Android не реализована.
- **Быстро списать расходник?** Нет (только через задачу `TRANSFER`/`PICK` в задачах).
- **Найти товар по названию или штрихкоду?** По штрихкоду — `GET /inventory/scan`. По названию — нет.
- **Простая инвентаризация?** Нет.
- **Работа без сложных складских заданий?** Нет: приложение построено вокруг задач (`my`, claim, start, complete).

## Offline и локальное хранение

- Локальной базы (Room/SQLite) нет. Есть только SharedPreferences для сессии.
- Очереди операций и синхронизации (`offline_sync.md` описывает проектирование) в коде не найдено.
- Поведение без сети: запрос падает, операция не сохраняется. Это недостаток для ТСД в зоне слабого Wi-Fi.

## Авторизация

- Вход по email + пароль или по PIN (`mobile-pin`, tenantSlug + email + PIN). PIN хранится bcrypt на сервере; на сервере действует блокировка после 5 неудачных попыток на 15 минут (см. раздел 13).
- Токены шифруются в SharedPreferences (`SessionStore`), refresh через `/auth/refresh`.

## Поддержка устройств

- ТСД: аппаратный сканер через broadcast (`HardwareScannerReceiver`). Конкретные производители (Zebra DataWedge, Honeywell и др.) в коде не разобраны; проверка на реальных устройствах не выполнялась.
- Минимальная версия SDK и targetSdk — в `app/build.gradle.kts`, не сверялись с актуальными требованиями магазинов.

## Тесты

8 unit-тестов (`ApiContractTest`, `WmsClientTest`, `ScanControllerTest`, `SessionManagerTest`, `TaskWorkflowControllerTest`, `HardwareScannerAdaptersTest`, `ScanCodeParserTest`, `WmsThemeContrastTest`). Не запускались в этом аудите.

## Итог

На диске есть рабочий каркас приложения для работника: вход, список задач, сканирование, выполнение задачи. Для предпринимателя с одной полкой приложение не подходит: нет товаров, приёмки, списания и поиска по названию. Перед признанием его частью продукта нужны: коммит в git, сборка и прогон тестов, решение по offline и согласование состава функций с веб-панелью.
