# Документы «Инвентума»

Единый указатель. Состояние на 31.12.2026.

**С чего начать.** Владельцу: [что мешает и что решить](REMAINING_BLOCKERS.md). Эксперту фонда: [матрица требований](REQUIREMENTS_MATRIX.md). Администратору клиента: [установка](ONPREM_DEPLOYMENT.md).

## Состояние проекта

| Документ | Что внутри | Для кого |
|---|---|---|
| [FINAL_REPORT.md](FINAL_REPORT.md) | Итоги работ, готовность, что нужно от владельца | Владелец |
| [REQUIREMENTS_MATRIX.md](REQUIREMENTS_MATRIX.md) | 31 требование: статус, код, тесты, что осталось | Владелец, эксперт |
| [REMAINING_BLOCKERS.md](REMAINING_BLOCKERS.md) | Внешние препятствия и вопросы владельцу с последствиями | Владелец |
| [IMPLEMENTATION_PROGRESS.md](IMPLEMENTATION_PROGRESS.md) | Что сделал каждый исполнитель | Владелец |
| [MASTER_CHECKLIST.md](MASTER_CHECKLIST.md) | Реестр работ, решения, долги | Команда |

## Программа

| Документ | Что внутри | Для кого |
|---|---|---|
| [TECHNICAL_DESCRIPTION.md](TECHNICAL_DESCRIPTION.md) | Из чего состоит программа и как защищены данные | Эксперт, разработчик |
| [ALGORITHMS.md](ALGORITHMS.md) | Формулы, параметры и пределы расчётов | Эксперт, разработчик |
| [KPI_DEFINITIONS.md](../implementation/KPI_DEFINITIONS.md) | Как считается каждый показатель | Руководитель склада |
| [API.md](../integration/API.md) | Запросы для внешних систем | Интегратор |
| [INTEGRATIONS.md](INTEGRATIONS.md) | Что проверено в обмене, подключение 1С | Интегратор, владелец |
| [LICENSES_AND_DEPENDENCIES.md](LICENSES_AND_DEPENDENCIES.md) | Чужие компоненты и их лицензии | Владелец, юрист |

## Испытания

| Документ | Что внутри | Для кого |
|---|---|---|
| [TEST_PROGRAM.md](TEST_PROGRAM.md) | Что проверяем, критерии, результаты, что впереди | Владелец, эксперт |
| [TEST_METHODOLOGY.md](TEST_METHODOLOGY.md) | Стенд, шаги и команды | Испытатель |
| [FORECAST_ACCURACY_REPORT.md](FORECAST_ACCURACY_REPORT.md) | Точность прогноза, проверка файла клиента | Эксперт, аналитик |
| [TEST_PROTOCOLS.md](TEST_PROTOCOLS.md) | Протоколы итоговой серии | Эксперт, владелец |
| [QA_ACCEPTANCE.md](QA_ACCEPTANCE.md) | Приёмка сценариев в браузере | Эксперт, владелец |
| [PERFORMANCE_REPORT.md](PERFORMANCE_REPORT.md) | Скорость сервера | Эксперт, разработчик |
| [SECURITY_REPORT.md](SECURITY_REPORT.md) | Проверка безопасности и остаточные риски | Эксперт, безопасность клиента |
| [BACKUP_RESTORE_REPORT.md](BACKUP_RESTORE_REPORT.md) | Копии, восстановление, обновление | Администратор |
| [ANDROID_FIELD_TESTS.md](ANDROID_FIELD_TESTS.md) | Проверка терминала руками, пустые таблицы | Испытатель на складе |
| [Протокол 25.12](../MEASUREMENTS_2026-12-25.md) | Замеры экранов и скорости, прежняя версия | Эксперт |

## Установка

| Документ | Что внутри | Для кого |
|---|---|---|
| [ONPREM_DEPLOYMENT.md](ONPREM_DEPLOYMENT.md) | Требования, копии, обновление, сбои | Администратор клиента |
| [ONPREM_INSTALL.md](../development/ONPREM_INSTALL.md) | Настройки и первый запуск | Администратор клиента |
| [ONPREM_UPGRADE.md](../development/ONPREM_UPGRADE.md) | Переход со старой версии | Администратор клиента |
| [LOCAL_DEVELOPMENT.md](../development/LOCAL_DEVELOPMENT.md) | Запуск для разработки | Разработчик |

## Продажа и пилот

| Документ | Что внутри | Для кого |
|---|---|---|
| [COMMERCIAL_READINESS.md](COMMERCIAL_READINESS.md) | Что можно продавать и обещать | Владелец, продавец |
| [LICENSING.md](LICENSING.md) | Тарифы, выпуск и установка лицензии | Продавец, администратор |
| [PILOT_ACCEPTANCE.md](PILOT_ACCEPTANCE.md) | Условия, программа на первые 30 дней, акт | Владелец, клиент |

## Отчётность фонду

| Документ | Что внутри | Для кого |
|---|---|---|
| [START1_INTERIM_REPORT.md](START1_INTERIM_REPORT.md) | Материалы к промежуточному отчёту | Руководитель проекта |
| [START1_FINAL_REPORT.md](START1_FINAL_REPORT.md) | Материалы к заключительному отчёту | Руководитель проекта |

## История

Прежние документы отражают состояние на свою дату. Если они расходятся с этим каталогом, верен этот каталог.

| Документ | Что внутри |
|---|---|
| [Соответствие 25.12](../BUSINESS_PLAN_COMPLIANCE_2026-12-25.md), [21.12](../BUSINESS_PLAN_COMPLIANCE_2026-12-21.md) | Прежние матрицы 31 требования |
| [Замеры 24.12](../MEASUREMENTS_2026-12-24.md) | Первый протокол |
| [Безопасность 14.12](../SECURITY_REVIEW_2026-12-14.md) | Первая проверка |
| [Аудит проекта](../PROJECT_AUDIT.md), [состояние](../audit/current-state/INVENTUM_FULL_CURRENT_STATE.md) | Обзор до доработок |
| [План задач](../IMPLEMENTATION_TASKS.md) | Прежний список работ |
| [Решения по пилоту](../implementation/commercial-pilot/PRODUCT_DECISIONS.md) | Прежние продуктовые решения |

Оформление интерфейса описано отдельно: [правила дизайна](../design-system/DESIGN_GOVERNANCE.md).

Проверка бизнес-плана от 30.12.2026, на которую ссылается матрица, лежит в рабочей папке владельца и в ветку не внесена.
