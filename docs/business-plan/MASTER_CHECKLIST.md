# Реестр работ «Инвентум»

Единый реестр оркестрации. Начат 30.12.2026 от ревизии `88c5be78`. Прежние планы (`INVENTUM_PILOT_TASKS.json`, `docs/implementation/commercial-pilot/`, `docs/IMPLEMENTATION_TASKS.md`) остаются историей: их задачи либо закрыты к 25.12, либо перенесены сюда.

Статусы: TODO, IN_PROGRESS, IMPLEMENTED, TESTING, VERIFIED, BLOCKED_EXTERNAL, FAILED_REVIEW, DONE. DONE ставится только после проверки оркестратором.

## Как продолжить работу

- Правила агентов: `D:\work_another\bp-wt\AGENT_RULES.md`. Деревья: `D:\work_another\bp-wt\<имя>`, ветки `orch/<имя>`.
- Общая ветка: `fix/admin-modal-padding`. Агенты не отправляют изменения сами: оркестратор сливает, проверяет и отправляет.
- В основной копии лежат незакоммиченные правки другой работы (ИВА, лендинг, бренд, часть Android и веба). Их нельзя коммитить и откатывать.
- Номера миграций: core 100–109, perf 110–119, forecast 120–129, slotting 130–139, workforce 140–149, loading 150–159, reports 160–169, security 170–179, license 180–189, integrations 190–199.

## Исходное состояние (WAVE 0)

| Проверка на `88c5be78` | Результат |
|---|---|
| Сервер, тесты без базы | 888 прошли, 252 требуют PostgreSQL |
| E2E через HTTP, PostgreSQL и Redis | 119 прошли |
| Веб | 405 прошли |
| Чистая база | все миграции до 090 применились |
| CI предыдущей ревизии `684e425e` | 7 из 7 задач |

## Задачи

| ID | Волна | Агент | Статус | Коммит |
|---|---|---|---|---|
| WMS-001 Сквозной цикл через HTTP | 1 | 01 core | IN_PROGRESS | |
| WMS-002 Целостность остатков | 1 | 01 core | IN_PROGRESS | |
| WMS-003 Частичная приёмка | 1 | 01 core | IN_PROGRESS | `684e425e` (основа) |
| WMS-004 Назначение по правам | 1 | 01 core | IN_PROGRESS | |
| PERF-001…003 Нагрузка | 1, 5 | 02 perf | IN_PROGRESS | |
| TSD-001…005 Терминал | 1 | 03 android | IN_PROGRESS | |
| SEC Аудит, 2FA, роль БД | 1 | 09 security | IN_PROGRESS | |
| OPS Установка, копии, обновление | 1 | 10 devops | IN_PROGRESS | |
| FORECAST-001…003 Прогноз и пополнение | 2 | 04 forecast | TODO | |
| SLOT-001…005 90 дней, габариты, слоттинг | 2 | 05 slotting | TODO | |
| STAFF-001…004 Персонал | 2, 3 | 06 workforce | TODO | |
| LOAD-001…004 Погрузка | 2 | 07 loading | TODO | |
| REPORT-001…003 Точность, KPI, XLS | 3 | 08 reports | TODO | |
| UI Проверка всех экранов | 3 | 08 reports | TODO | |
| COMMERCIAL-001 Пилот 30 дней | 4 | 11 license | TODO | |
| COMMERCIAL-002, 003 Тарифы и лицензии | 4 | 11 license | TODO | |
| INT API обмена, 1С | 4 | 11 integrations | TODO | |
| QA Приёмочный прогон | 5 | 12 | TODO | |
| REVIEW Независимое ревью | 5, 6 | 14 | TODO | |
| DOCS Документы и матрица 31 | 7 | 13 | TODO | |
