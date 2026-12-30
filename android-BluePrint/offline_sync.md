# Автономный контур терминала (Transactional Outbox + идемпотентный sync)

> **Статус Android (21.12.2026).** Реализовано на платформенной SQLite (`SqliteLocalStore`), а не на Room:
> KSP и kapt для Kotlin 2.2.10 нет в локальном кэше Gradle. Код: `offline/LocalStore.kt`, `offline/SyncEngine.kt`,
> `offline/SqliteLocalStore.kt`, `offline/TerminalOffline.kt`, `data/OfflineTaskController.kt`, `api/SyncContract.kt`.
> Тесты: `app/src/test/.../offline/` (JVM), `app/src/androidTest/.../offline/` (эмулятор или устройство).
> Сценарий смены `app/src/sharedTest/.../ShiftScenario.kt` идёт против настоящего сервера: 9 часов без связи,
> перезапуски, потерянный ответ, сверка остатков. Как запустить, написано в `ShiftAgainstServerTest.kt` и `ShiftInstrumentedTest.kt`. Правила ниже выполняются, кроме пункта про Room-пример.

Эталонная реализация клиента — `web-BluePrint/src/shared/lib/offline/` (тесты: `__tests__/offline.test.ts`).
Android-клиент (Room + WorkManager) должен повторять тот же контракт.

## Правила
1. **Одна локальная транзакция = изменение состояния + строка outbox.** Room: `@Transaction`, обе записи в одном `withTransaction {}`.
2. **`opId` — UUID v4, создаётся один раз** при записи в outbox и не меняется при ретраях. Это ключ идемпотентности на сервере (`UNIQUE(tenant_id, op_id)`).
3. Порядок строго по `seq` (монотонный счётчик). Сервер применяет пакет по порядку и при временном сбое останавливается (остаток → `RETRY`, `SKIPPED_ORDER`).
4. Перед сетевым вызовом строки помечаются `SENDING` (персистентно). После падения приложения `SENDING → PENDING` и отправка повторяется — безопасно, т.к. `opId` тот же.
5. Задержка после восстановления связи ≤ 30 с. Backoff движка: `d = min(20 с, 2 с · 2^attempts)`, задержка ∈ [d/2, d]. Пока приложение на экране, раз в 10 с очередь отправляется без учёта backoff и подтягиваются изменения (10 с паузы + не более 20 с на запрос). В фоне: WorkManager с `NETWORK_CONNECTED`; неудачная отправка ставит новое задание через 15 с, растущий backoff WorkManager не используется. Фоновые сроки на устройстве (Doze, энергосбережение) не измерялись.
6. Исходы сервера: `APPLIED`/`DUPLICATE` → удалить строку; `REJECTED` → оставить как `REJECTED`, показать работнику с причиной (убирает он сам) и сбросить курсор, чтобы следующий pull вернул серверное состояние; `RETRY`/`IN_FLIGHT` → backoff. Ответ всего запроса 400/413/422 отклоняет первую операцию; любые другие ошибки очередь не трогают.
7. `occurredAt` — реальное время действия на терминале; сервер сохраняет его как `started_at`/`completed_at` (окно: 7 суток назад … +5 мин), чтобы KPI не искажались задержкой синхронизации.
8. Pull: курсор `since` хранится в `meta`; задачи с локальными неотправленными операциями не перезаписываются.
9. `taskData` (последняя страница pull) заменяет прежнюю копию и хранится в `meta` частями; очищается при смене аккаунта. Терминал передаёт `taskDataHash` сохранённой копии; пока она актуальна, сервер отвечает `taskData: null`, и копия остаётся. Без сети (или при 5xx) скан задания проверяется по ней: товар по штрихкоду (GTIN-14 с ведущим 0 = EAN-13) или SKU, ячейка по штрихкоду или по коду, если такой код на складе один. При `truncated=true` неизвестный код не считается неверным.
10. Завершённые и отменённые задания без неотправленных действий удаляются с терминала при обновлении списка.
11. Свободное задание терминал берёт через `POST /tasks/auto-assign`, только при связи. Склад: тот, где были последние задания (`meta.warehouse`), иначе единственный склад из `GET /auth/me`. Остаток после частичной приёмки тоже приходит так.

## Room
```kotlin
@Entity(tableName = "outbox", indices = [Index("status", "nextAttemptAt")])
data class OutboxEntry(
  @PrimaryKey val opId: String,
  val seq: Long,                 // AUTOINCREMENT-подобный счётчик из таблицы meta
  val type: String,              // INVENTORY_MOVE | TASK_START | TASK_COMPLETE | TASK_FAIL
  val payloadJson: String,
  val occurredAt: String,        // ISO-8601
  val status: String,            // PENDING | SENDING | REJECTED
  val attempts: Int,
  val nextAttemptAt: Long,
  val lastErrorCode: String?, val lastErrorMessage: String?,
)

@Dao interface TaskDao {
  @Transaction suspend fun complete(taskId: String, notes: String?) {
    markCompleted(taskId)                       // локальное состояние
    outbox.insert(OutboxEntry(opId = uuid(), seq = nextSeq(), type = "TASK_COMPLETE", ...))
  }
}
```

## API
- `POST /sync/push` `{ deviceId, operations: [{ opId, type, payload, occurredAt }] }` → `{ serverTime, results: [{ opId, outcome, result?, error? }] }`
- `GET /sync/pull?since=<cursor>&warehouseId=<id>` → `{ cursor, full, tasks, catalog: { products, cells } }`
