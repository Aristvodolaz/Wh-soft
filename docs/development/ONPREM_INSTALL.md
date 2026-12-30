# Установка у клиента: Docker Compose на Linux

Одна машина, на ней API, веб-панель, PostgreSQL, Redis, TLS-прокси и ежедневная копия базы. Наружу открыты только порты 80 и 443.

Эту установку с нуля проверяет задача CI `Docker installation` ([docker-install.sh](../../backend-BluePrint/test/docker-install.sh)): сборка, первый администратор и организация, вход по HTTPS, веб-сокет, запись данных, копия, восстановление, перезапуск. Действующую систему обновляйте по [ONPREM_UPGRADE.md](ONPREM_UPGRADE.md).

## Установка

Нужны Docker с Compose v2 и каталоги `backend-BluePrint` и `web-BluePrint` рядом. Команды выполняются в `backend-BluePrint`.

1. Скопируйте `.env.example` в `.env` и заполните:

   | Переменная | Значение |
   |---|---|
   | `APP_ENV` | `production` |
   | `WMS_DOMAIN` | адрес системы, например `wms.example.com` |
   | `APP_CORS_ORIGIN` | `https://` и тот же адрес |
   | `WMS_TLS` | см. ниже |
   | `DB_OWNER_USER`, `DB_OWNER_PASSWORD` | владелец таблиц, только для миграций и копий |
   | `DB_USER`, `DB_PASSWORD` | другое имя и другой пароль, роль API |
   | `REDIS_PASSWORD`, `JWT_SECRET`, `JWT_REFRESH_SECRET` | три разных значения `openssl rand -hex 32` |

2. Запустите: `docker compose up -d --build --wait`.
3. Откройте `https://<WMS_DOMAIN>/login`.

## Первый администратор и организация

1. Создайте администратора платформы с консоли сервера, подставив его почту. Пароль (от 12 символов) команда спросит дважды и не покажет:

   ```
   docker compose run --rm -e PLATFORM_BOOTSTRAP_EMAIL=<почта> migrate node dist/infrastructure/database/scripts/platform-bootstrap.js --production
   ```

   Без `--production` команда отказывает. Когда администратор уже есть, она тоже отказывает (код 2), следующих добавляйте в веб-панели. Создание записывается в журнал платформы. Команду выполнит любой, у кого есть доступ к Docker на сервере: ограничьте его.
2. Войдите в веб-панель, организация `inventum-platform`.
3. В разделе `/admin` создайте организацию клиента, активируйте её и отправьте её администратору ссылку-приглашение. Пробный период начинается с активации. Часовой пояс берётся из вашего браузера и показан в подтверждении; если клиент в другом поясе, смените его в окне «Подписка».

## Сертификат

| `WMS_TLS` | Когда подходит |
|---|---|
| адрес почты | Сервер доступен из интернета: бесплатный сертификат Let's Encrypt |
| `/certs/cert.pem /certs/key.pem` | Свой сертификат от общеизвестного центра. Файлы положите в `backend-BluePrint/certs` |
| `internal` | Только браузеры, которым вручную добавлен корневой сертификат: `docker compose cp proxy:/data/caddy/pki/authorities/local/root.crt .` |

**Терминалам нужен один из первых двух вариантов.** Рабочая сборка Android-приложения доверяет только системным сертификатам, сервер с `internal` она не примет.

## Копии базы

Служба `backup` делает копию при запуске и дальше раз в сутки в `BACKUP_HOUR_UTC`, хранит `BACKUP_KEEP_DAYS` дней в `BACKUP_DIR`. Старые копии удаляются только после успешной новой. Если свежей копии нет больше 26 часов, `docker compose ps` показывает службу как `unhealthy`.

**Копии лежат на той же машине.** При потере диска пропадут и они: настройте отправку каталога в другое место. Копия содержит данные всех организаций и хеши паролей, ограничьте к ней доступ.

Копия вручную: `docker compose exec backup sh /backup.sh once`.

Восстановление идёт в новую базу, старая остаётся нетронутой:

```
docker compose stop proxy api
docker compose exec backup createdb wms_restored
docker compose exec backup pg_restore --enable-row-security --no-owner --exit-on-error -d wms_restored /backups/<файл>.dump
```

Затем укажите `DB_NAME=wms_restored` в `.env` и выполните `docker compose up -d --wait`. Служба `migrate` сама выдаст права роли API.
