# 04. Аудит базы данных

Источник схемы: миграции `backend-BluePrint/src/infrastructure/database/migrations/` (21 файл, 001–021). Миграции 014–021 не отслеживаются git. Схема подтверждена чтением DDL; на живой БД не проверялась (Docker недоступен).

## Таблицы, созданные миграциями

| Таблица | Миграция | Назначение | Ключевые поля / ограничения |
| :--- | :--- | :--- | :--- |
| `tenants` | 001 | Организация (арендатор) | `plan` enum STARTER/GROWTH/BUSINESS/ENTERPRISE, `is_active`, `max_users` (5), `max_warehouses` (1), `settings` jsonb, `slug` UNIQUE |
| `users` | 002 | Пользователь | `tenant_id`, `email`, `password_hash`, `pin_hash`, `role`, `is_active`, `refresh_token_hash` (legacy), `last_login_at` |
| `warehouses` | 003 | Склад | `tenant_id`, `code`, `address`, `timezone`, `settings` |
| `zones` | 004 | Зона хранения | `warehouse_id`, `code`, `type`, FK на склад |
| `cells` | 005 | Ячейка | `zone_id`, `code`, `barcode`, `aisle`, `bay`, `level`, `position`, `max_weight`, `max_volume`, `is_active`, `is_occupied` |
| `products` | 006 | Товар (номенклатура) | `sku`, `name`, `barcode`, `unit`, `weight`, `volume`, `min_stock_level`, `max_stock_level`, `reorder_point`, `attributes` jsonb |
| `inventory_items` | 007 (+016) | Остаток по позиции | `warehouse_id` NOT NULL, `cell_id` NULL, `product_id`, `quantity`, `reserved_quantity`, `lot_number`, `serial_number`, `expiry_date`, `cost_price`; CHECK `quantity >= 0`, `reserved <= quantity`; уникальность серийного номера по tenant; уникальность стокового идентификатора |
| `batches` | 008 | Партия | `product_id`, `batch_number`, `lot_number`, `quantity`, `expiry_date`. Использование в движениях не подтверждено |
| `inventory_movements` | 009 (+016) | Журнал движений | `from_cell_id`, `to_cell_id`, `inventory_item_id`, `type`, `status`, `quantity`, `reference`, `performed_by`, `completed_at`; +`lot_number`, `serial_number`, `expiry_date` |
| `orders` | 010 | Заказ | `warehouse_id` NOT NULL, `order_number`, `type`, `status`, `customer_name/email/phone`, `shipping_address`, `priority`, `confirmed_at`, `shipped_at`, `created_by`, `confirmed_by`, `metadata` |
| `order_items` | 011 | Строка заказа | `order_id`, `product_id`, `inventory_item_id`, `requested_quantity`, `allocated_quantity`, `picked_quantity`, `unit_price` |
| `tasks` | 012 | Складское задание | `type`, `status`, `priority`, `assigned_to`, `order_id`, `inventory_movement_id`, `from_cell_id`, `to_cell_id`, `product_id`, `quantity`, `due_at` |
| `sync_operations` | 013 (+019) | Журнал идемпотентности sync | `op_id`, `device_id`, `user_id`, `type`, `status`, `response`, `client_created_at`; `body_hash` (019) |
| `user_sessions` | 014 | Сессии refresh | `user_id`, `refresh_hash`, `previous_refresh_hash`, `expires_at`, `rotated_at`, `revoked_at` |
| `order_reservations` | 017 | Резерв под заказ | `IF NOT EXISTS`; колонки в миграции не разбирались построчно |
| `inbound_receipts` | 018 | Приёмка | `IF NOT EXISTS`; колонки не разбирались построчно |
| `domain_outbox` | 020 | Outbox событий | `type`, `aggregate_id`, `payload`, `occurred_at` |
| `employee_warehouses`, `employee_shifts`, `admin_actions` | 021 | Назначение на склад, смены, журнал админ-действий | `user_id`, `warehouse_id`, `starts_at`, `ends_at`; `actor_id`, `action`, `target_id`, `detail` |

Миграция 015 (`TenantCompositeForeignKeys`) вводит составные FK `(tenant_id, id)`; при расхождениях данных миграция останавливается и ничего не удаляет (по тексту миграции 016).

## Таблицы, используемые кодом, но не создаваемые миграциями

| Таблица | Где используется | Последствие |
| :--- | :--- | :--- |
| `order_picks` | `order-commands.ts`, `fulfill-stock.ts`, `orders.service.ts` | Отбор (`POST /orders/:id/picks`) падает на SQL |
| `order_shipments` | `fulfill-stock.ts` | Частичная/полная отгрузка с журналом падает |
| `task_events` | `task-lifecycle.ts` | Журнал событий задачи не пишется |
| `task_effects` | `task-lifecycle.ts` | Эффекты задачи (перемещение) не фиксируются |
| `slotting_applications` | `slotting.service.ts` (`plan_id`) | Применение плана размещения падает |

Во всех пяти случаях DDL есть только в тестовых `*.pg.spec.ts` (ручные `CREATE TABLE`). Это значит: тесты «зелёные» на собственной схеме, а миграционный путь (`npm run migration:run` в CI-джобе `backend-e2e`) до рабочего состояния не доводит. Требуется отдельная миграция; в этом аудите ничего не создавалось.

## Таблицы, которых нет

`subscriptions`, `plans`/`tariffs` (тариф — только enum в `tenants`), `invoices`, `payments`, `feature_flags`, `pallets`, `counterparties`/`suppliers`/`customers` (есть только поля в `orders`), `inventory_counts`/`inventory_count_lines` (инвентаризация выполняется через `adjust` и задания `COUNT`), `shelves`/`racks` (стеллаж — поля ячейки), `units_of_measure` (единица — enum в `products.unit`), `shipments` (отгрузка — статус `orders.shipped_at` и таблица `order_shipments`, которой в миграциях нет).

## ER-диаграмма (ядро, по подтверждённым FK)

```mermaid
erDiagram
  tenants ||--o{ users : has
  tenants ||--o{ warehouses : has
  warehouses ||--o{ zones : contains
  zones ||--o{ cells : contains
  warehouses ||--o{ inventory_items : stores
  products ||--o{ inventory_items : stocked_as
  cells o|--o{ inventory_items : located_at
  products ||--o{ batches : has
  inventory_items ||--o{ inventory_movements : moves
  cells o|--o{ inventory_movements : from_to
  warehouses ||--o{ orders : receives
  orders ||--o{ order_items : contains
  products ||--o{ order_items : refers
  inventory_items o|--o{ order_items : allocated_from
  orders o|--o{ tasks : spawns
  inventory_movements o|--o{ tasks : links
  users o|--o{ tasks : assigned_to
  users ||--o{ user_sessions : opens
  users ||--o{ employee_warehouses : assigned
  warehouses ||--o{ employee_warehouses : at
  tenants ||--o{ domain_outbox : emits
```

Связи `order_picks`, `order_shipments`, `task_events`, `task_effects`, `slotting_applications` на диаграмме не показаны, т.к. в схеме миграций их нет.

## Индексы и конкуренция

- Индексы по `warehouse_id`, `(warehouse_id, product_id)`, `cell_id` (partial, `WHERE cell_id IS NOT NULL`), статусам заказов `(warehouse_id, status)`, приоритетам.
- Уникальный ключ стоковой позиции (`uq_inventory_stock_identity`) и уникальный серийный номер (`uq_inventory_serial_per_tenant`) — миграция 016.
- Блокировки строк в приложении: `FOR UPDATE` для остатков, заказов и строк; `FOR UPDATE SKIP LOCKED` для захвата задач.

## Целостность и ограничения

- `quantity >= 0`, `reserved_quantity >= 0`, `reserved <= quantity` — на уровне БД.
- `cell_id` nullable: остаток без ячейки допустим на уровне БД. Бизнес-правило «товар должен быть в ячейке» не закреплено.
- `orders.warehouse_id` NOT NULL: заказ без склада невозможен.
- `tenants.max_users`, `max_warehouses` — значения хранятся, в приложении не проверяются.
- Политики `ON DELETE` по FK построчно не сверялись. API удаления организации и склада в контроллерах нет (есть только `DELETE /orders/:id/items/:itemId`).
- Нет row-level security (RLS); изоляция только на уровне приложения (`tenant_id` в WHERE, составные FK).

## Смешение legacy и нового

- `users.refresh_token_hash` (002) и `user_sessions` (014) решают одну задачу. Нужен выбор одного механизма и миграция удаления.
- `inventory_items.lot_number/serial_number/expiry_date` и таблица `batches` — два способа описать партию.

## Ответы на вопросы запроса (раздел 5)

1. Организация без полноценного склада: да — `tenants` создаётся без складов; склад создаётся отдельно.
2. Одно логическое место хранения: да, склад + одна зона + одна ячейка.
3. Зоны, стеллажи, ячейки обязательны? Для остатка с `cell_id` — нет (nullable). Для перемещения между ячейками — да.
4. Остатки без палет: да, палет в модели нет.
5. Без партий и серийных номеров: да, поля nullable; ограничения серийного номера срабатывают только при его наличии.
6. Организация с одним пользователем: да.
7. Пригодность для микробизнеса: модель избыточна по числу сущностей (зоны, ячейки, резервы, outbox), но расширяема; основной блокер — отсутствующие таблицы и обход отгрузки, а не модель.
8. Расширение без потери данных: да, аддитивные миграции; риск — миграции 015/016 останавливаются при нарушении целостности.
9. Нужные миграции: создать `order_picks`, `order_shipments`, `task_events`, `task_effects`, `slotting_applications`; удалить/объединить `refresh_token_hash`; решить судьбу `batches`; добавить `subscriptions`/`plans`, если тарификация нужна.
10. Ограничения: обязательный `orders.warehouse_id`; FK на приёмку через заказ; отсутствие RLS; ручной DDL в тестах вместо миграций.
