# Обновление установленной системы до версии с row-level security

Нужно один раз, при переходе с версии, где API и таблицы принадлежали одной роли БД. Новая установка этого не требует: достаточно заполнить `.env` по `.env.example`.

**Проверено:** миграции и создание роли (`deploy.ts`) на чистой PostgreSQL 16.14 без Docker, учебное восстановление копии.
**Проверено в CI:** установка с нуля теми же контейнерами.
**Проверено 30.12.2026 без Docker:** обновление базы версии `main` (коммит `0505379f`) с данными, повторный запуск, вход старым паролем и заказы, созданные старой версией.
**Проверяет задача CI `Docker upgrade`** ([docker-upgrade.sh](../../backend-BluePrint/test/docker-upgrade.sh)): шаги ниже и откат на копию.
**Не проверено:** Kubernetes и база клиента. Первый прогон сделайте на копии.

## Почему нельзя оставить старый `.env`

Политики RLS не действуют на суперпользователя. В старой установке `DB_USER` — суперпользователь контейнера PostgreSQL. API в рабочем режиме с такой ролью не запускается.

## До обновления: заказы в работе

Старая версия не резервировала товар и не вела отбор. Заказ на отгрузку, который в ней подтвердили, но не отгрузили, в новой версии нельзя ни собрать, ни отгрузить, можно только отменить. Найдите такие заказы:

```
docker compose exec -T postgres psql -U <старый DB_USER> -d wms_db -c "SELECT order_number, status FROM orders WHERE type IN ('OUTBOUND','TRANSFER') AND status IN ('CONFIRMED','IN_PICKING','PICKED','IN_PACKING','PACKED') ORDER BY 1"
```

Отгрузите их в старой версии или отмените и создайте заново после обновления. Черновики и приёмки продолжают работать, их трогать не нужно.

## Порядок для Docker Compose

1. Остановите API и сделайте копию базы. Без копии не продолжайте.

   ```
   docker compose stop api
   docker compose exec -T postgres pg_dump -U <старый DB_USER> -d wms_db -Fc > before-rls.dump
   ```

2. Измените `.env`:

   | Переменная | Значение |
   |---|---|
   | `DB_OWNER_USER`, `DB_OWNER_PASSWORD` | **старые** `DB_USER` и `DB_PASSWORD` |
   | `DB_USER`, `DB_PASSWORD` | **новое** имя, например `wms_api`, и новый пароль |
   | `REDIS_PASSWORD` | обязателен |
   | `JWT_SECRET`, `JWT_REFRESH_SECRET` | не короче 32 символов, разные |
   | `APP_CORS_ORIGIN` | адрес веб-панели с `https://`; с `http://` API не запустится |
   | `WMS_DOMAIN`, `WMS_TLS` | адрес и сертификат, см. [ONPREM_INSTALL.md](ONPREM_INSTALL.md) |

   Не вписывайте в `DB_OWNER_USER` новое имя: переменные `POSTGRES_*` на существующий том не действуют, и такой роли в базе не будет.

3. Запустите: `docker compose up -d --build`. Если на машине уже есть свой прокси на портах 80 и 443, запускайте без нашего: `docker compose up -d --build api web backup`. Служба `migrate` применит миграции, создаст роль API и выдаст ей доступ только к данным. API ждёт её успешного завершения.
4. Проверьте: `docker compose logs migrate` содержит `role wms_api is ready`, вход в веб-панель работает, остатки видны. Пароли прежние, но всем нужно войти заново.
5. Проведите инвентаризацию. Старая версия при отгрузке заказа **не списывала остаток**, поэтому в базе он завышен на всё, что отгрузили раньше.

Если что-то пошло не так, вернитесь на прежнюю версию. Всё, что внесли после обновления, при этом пропадёт.

```
docker compose exec -T postgres createdb -U <старый DB_USER> wms_before
docker compose exec -T postgres pg_restore -U <старый DB_USER> --exit-on-error -d wms_before < before-rls.dump
docker compose down
```

Затем в каталоге прежней версии с прежним `.env` укажите `DB_NAME=wms_before` и выполните `docker compose up -d --build`. Не добавляйте к `down` ключ `-v`: он удалит базу.

## Kubernetes

Создайте секрет `wms-db-owner` с `DB_OWNER_USER` и `DB_OWNER_PASSWORD`. В `wms-api-secrets` замените `DB_USER` и `DB_PASSWORD` на новую роль. Перед выкладкой выполните задание `k8s/migrate-job.yaml` и дождитесь его завершения.

## Число процессов

`APP_WORKERS` — сколько процессов API запустить на машине, не больше числа ядер. `DB_POOL_MAX` — соединений у одного процесса. `APP_WORKERS × DB_POOL_MAX` плюс по одному соединению на процесс должно быть меньше `max_connections` PostgreSQL (по умолчанию 100). В Kubernetes оставьте `APP_WORKERS=1` и увеличивайте число реплик.
