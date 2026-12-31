# Чужие компоненты и их лицензии

Для владельца, юриста и эксперта фонда. Собрано 31.12.2026 скриптом из `package.json`, `package-lock.json` и файлов установленных пакетов. Для Android — из `build.gradle.kts` и описаний (POM) в локальном кэше Gradle. Ничего не устанавливалось.

Это инвентаризация, а не заключение юриста.

## Главное

1. В списке прямых зависимостей нет GPL, AGPL и LGPL.
2. **Есть четыре места с обязательствами**, см. таблицу. Главное из них — Redis: нужна проверка юриста.
3. Код проекта закрыт этими лицензиями не «заражается»: библиотеки MIT, Apache, BSD и ISC требуют только сохранить их уведомления.
4. Тексты лицензий сервера и веба уже лежат в образах: в них целиком входят рабочие `node_modules`. У 51 пакета из 585 файла лицензии нет, известно только название из описания. **В приложении терминала (APK) уведомлений нет**, до первой продажи их нужно добавить.
5. Права на название и знак «Инвентум» не проверялись: [ASSET_LICENSES.md](../design-system/brand/ASSET_LICENSES.md).

## Лицензии с обязательствами

| Компонент | Лицензия | Попадает к клиенту | Что это значит |
|---|---|---|---|
| Образ `redis:7-alpine` | У Redis 7.4 и новее — RSALv2 или SSPLv1, по выбору. До 7.4 — BSD | Да | Метка `7-alpine` не закрепляет версию. На стенде стояла 7.4.12. Обычное использование внутри склада обе лицензии допускают, но это не свободные лицензии. Особенно важно для будущего SaaS: юрист должен посмотреть условия о предоставлении как услуги. Замена — Valkey (BSD), с проектом не проверялась |
| `@img/sharp-libvips-*` 1.3.5 (через `next`) | LGPL-3.0-or-later | Вероятно, да: необязательная зависимость Next.js, при сборке образа не удаляется. Сам образ не вскрывался | Отдельная библиотека. Нужно приложить текст лицензии и не запрещать её замену |
| `axe-core` 4.11.1 (через Storybook) | MPL-2.0 | Нет, только разработка | Обязательства возникают при изменении её файлов. Не меняли |
| Шрифты Exo 2, Manrope, DM Sans, IBM Plex Mono | OFL-1.1 | DM Sans и IBM Plex Mono — в веб-панели | Приложить текст лицензии, не продавать шрифт отдельно. Тексты лежат в `web-BluePrint/public/fonts` |

Мелочи: `caniuse-lite` — CC-BY-4.0, нужно указание авторства; DejaVu Sans в отчётах PDF — лицензия Bitstream Vera, текст приложен; `domain-browser` — Artistic-2.0, только разработка.

## Сервер

Прямых рабочих зависимостей 29, для разработки 26. Всего пакетов в дереве 854.

### Рабочие

| Лицензия | Пакеты |
|---|---|
| MIT | @nestjs/common 10.4.22, @nestjs/config 3.3.0, @nestjs/core 10.4.22, @nestjs/event-emitter 2.1.1, @nestjs/jwt 10.2.0, @nestjs/passport 10.0.3, @nestjs/platform-express 10.4.22, @nestjs/platform-socket.io 10.4.22, @nestjs/swagger 7.4.2, @nestjs/terminus 10.3.0, @nestjs/throttler 5.2.0, @nestjs/typeorm 10.0.2, @nestjs/websockets 10.4.22, bcryptjs 2.4.3, class-transformer 0.5.1, class-validator 0.14.4, helmet 7.2.0, ioredis 5.10.0, passport 0.7.0, passport-jwt 4.0.1, passport-local 1.0.0, pg 8.20.0, swagger-ui-express 5.0.1, typeorm 0.3.31, uuid 11.1.1 |
| Apache-2.0 | reflect-metadata 0.2.2, rxjs 7.8.2 |
| BSD-2-Clause | dotenv 16.4.5 |
| BSD-3-Clause | joi 17.13.9 |

### Только разработка

| Лицензия | Пакеты |
|---|---|
| MIT | @nestjs/cli 10.4.9, @nestjs/schematics 10.2.3, @nestjs/testing 10.4.22, @types/bcryptjs 2.4.6, @types/dotenv 8.2.3, @types/express 4.17.25, @types/jest 29.5.14, @types/node 20.19.37, @types/passport-jwt 4.0.1, @types/passport-local 1.0.38, @types/supertest 6.0.3, @types/uuid 9.0.8, @typescript-eslint/eslint-plugin 7.18.0, eslint 8.57.1, eslint-config-prettier 9.1.2, eslint-plugin-prettier 5.5.5, jest 29.7.0, prettier 3.8.1, source-map-support 0.5.21, supertest 7.2.2, ts-jest 29.4.15, ts-loader 9.5.4, ts-node 10.9.2, tsconfig-paths 4.2.0 |
| BSD-2-Clause | @typescript-eslint/parser 7.18.0 |
| Apache-2.0 | typescript 5.9.3 |

У пакета `pause` 0.0.1 (через `passport`) в описании лицензии нет, но в его `Readme.md` приведён текст MIT.

## Веб-панель

Прямых рабочих 26, для разработки 23. Всего пакетов 1543.

### Рабочие

| Лицензия | Пакеты |
|---|---|
| MIT | @hookform/resolvers 5.9.2, @tanstack/react-query 5.90.21, @tanstack/react-query-devtools 5.91.3, @types/jsbarcode 3.11.4, @types/papaparse 5.5.2, @types/qrcode 1.5.6, axios 1.22.0, clsx 2.1.1, date-fns 3.6.0, fflate 0.8.4, jsbarcode 3.12.3, next 15.5.31, papaparse 5.7.2, qrcode 1.5.4, react 18.3.1, react-dom 18.3.1, react-hook-form 7.71.2, react-hot-toast 2.6.0, recharts 2.15.4, socket.io-client 4.8.1, tailwind-merge 2.6.1, tailwindcss 3.4.19, zod 4.6.7, zustand 4.5.7 |
| Apache-2.0 | class-variance-authority 0.7.1 |
| ISC | lucide-react 0.400.0 |

### Только разработка

| Лицензия | Пакеты |
|---|---|
| MIT | @storybook/addon-a11y 8.6.19, @storybook/nextjs 8.6.19, @storybook/react 8.6.19, @testing-library/dom 10.4.1, @testing-library/jest-dom 6.9.1, @testing-library/react 16.3.2, @testing-library/user-event 14.6.1, @types/node 20.19.37, @types/react 18.3.28, @types/react-dom 18.3.7, autoprefixer 10.4.27, eslint 8.57.1, eslint-config-next 15.5.31, jest 30.5.2, jest-environment-jsdom 30.3.0, msw 2.12.13, postcss 8.5.35, storybook 8.6.19, ts-jest 29.4.15, ts-node 10.9.2, webpack 5.97.1 |
| Apache-2.0 | fake-indexeddb 6.2.2, typescript 5.9.3 |

У `browser-assert` 1.2.1 (через Storybook, только разработка) лицензия **не установлена**: в описании пакета её нет.

## Сайт

Прямых рабочих 5, для разработки 7. Всего пакетов 150. Клиенту не передаётся.

### Рабочие

| Лицензия | Пакеты |
|---|---|
| MIT | next 16.5.1, react 19.3.1, react-dom 19.3.1 |
| OFL-1.1 | @fontsource/exo-2 5.3.1, @fontsource/manrope 5.3.2 |

### Только разработка

| Лицензия | Пакеты |
|---|---|
| MIT | @types/node 20.19.37, @types/react 19.3.3, @types/react-dom 19.3.0, autoprefixer 10.4.27, postcss 8.5.35, tailwindcss 3.4.19 |
| Apache-2.0 | typescript 5.9.3 |

## Терминал Android

Версии — из [build.gradle.kts](../../android-BluePrint/app/build.gradle.kts) и [build.gradle.kts](../../android-BluePrint/build.gradle.kts). Лицензия — из файла POM той же версии. Косвенные зависимости не разбирались.

| Компонент | Версия | Лицензия | В приложении |
|---|---|---|---|
| Compose BOM | 2026.05.00 | Apache-2.0 | да |
| Compose `ui`, `ui-tooling-preview` | 1.11.1 (из BOM) | Apache-2.0 | да |
| Compose `material3` | 1.4.0 (из BOM) | **не установлена**: в кэше нет описания | да |
| `activity-compose` | 1.10.1 | Apache-2.0 | да |
| `core-ktx` | 1.16.0 | Apache-2.0 | да |
| `lifecycle-runtime-ktx` | 2.9.4 | **не установлена**: в кэше нет этой версии | да |
| `kotlinx-coroutines-android` | 1.10.2 | Apache-2.0 | да |
| `kotlinx-serialization-json` | 1.9.0 | Apache-2.0 | да |
| `okhttp` | 4.12.0 | Apache-2.0 | да |
| `work-runtime-ktx` | 2.10.0 | Apache-2.0 | да |
| `zxing-android-embedded` | 4.3.0 | Apache-2.0 | да |
| Compose `ui-tooling` | 1.11.1 (из BOM) | Apache-2.0 | отладочная сборка |
| `junit` | 4.13.2 | EPL-1.0 | нет, тесты |
| `androidx.test:runner` | 1.6.2 | Apache-2.0 | нет, тесты |
| `androidx.test.ext:junit` | 1.2.1 | **не установлена**: в кэше нет описания | нет, тесты |
| Android Gradle Plugin | 9.5.3 | Apache-2.0 | нет, сборка |
| Плагин Kotlin Compose | 2.2.10 | **не установлена**: в кэше нет описания | нет, сборка |

## Образы Docker

| Образ | Где | Лицензия основной программы |
|---|---|---|
| `node:22.14.0-alpine` | API и веб | Node.js — MIT |
| `postgres:16-alpine` | база и копии | PostgreSQL License |
| `redis:7-alpine` | счётчики запросов | см. выше |
| `caddy:2-alpine` | HTTPS | Apache-2.0 |

Эту таблицу и строку о Redis составили по опубликованным условиям проектов: в репозитории образов нет, **по файлам не проверено**. В основе образов Alpine Linux, внутри есть программы под GPL (например, BusyBox). Клиент скачивает образы сам из Docker Hub. Если передавать их на диске, обязанность приложить тексты лицензий и предложить исходный код ложится на продавца.

Версии `7-alpine`, `16-alpine` и `2-alpine` со временем указывают на новые сборки. Для повторяемой поставки закрепите точные номера.

## Что сделать до первой продажи

1. Показать юристу условия Redis или заменить его.
2. Добавить уведомления о библиотеках в приложение терминала и решить с юристом, нужен ли отдельный файл `THIRD_PARTY_NOTICES`.
3. Уточнить строки «не установлена».
4. Проверить название и знак по базе товарных знаков.
