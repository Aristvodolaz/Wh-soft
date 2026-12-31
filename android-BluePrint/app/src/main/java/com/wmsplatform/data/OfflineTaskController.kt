package com.wmsplatform.data

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.TaskPage
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.offline.LocalStore
import com.wmsplatform.offline.NewOp
import com.wmsplatform.offline.OpStatus
import com.wmsplatform.offline.OutboxCounts
import com.wmsplatform.offline.OutboxOp
import com.wmsplatform.offline.SyncEngine
import com.wmsplatform.offline.SyncOutcome
import com.wmsplatform.scanner.ParsedScanCode
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth

/**
 * Task actions that work without a network. A start, complete or fail changes the local cache
 * and the outbox in one transaction, then tries to send. The server decides the final state:
 * a refused operation is reported to the worker and the cache is refreshed from the server.
 *
 * Claim and single-task refresh stay online-only: they need the server's current assignment.
 */
class OfflineTaskController(
    private val store: LocalStore,
    private val engine: SyncEngine,
    private val online: TaskWorkflowController,
    /** Called when an action could not be sent at once, so a background sync is scheduled. */
    private val requestSync: () -> Unit = {},
    private val clockMs: () -> Long = { System.currentTimeMillis() },
) {
    /** Pulls the cache when the network allows, then lists the cached tasks (filtered by [search]). */
    suspend fun loadMyTasks(
        cursor: String? = null,
        limit: Int? = null,
        search: String? = null,
    ): TaskPage {
        flushQueue()
        pullOrKeepCache()
        rememberWarehouse()
        dropFinished()
        val needle = search?.trim()?.lowercase().orEmpty()
        val items = cachedTasks().filter { needle.isEmpty() || it.title.lowercase().contains(needle) }
        return TaskPage(items = items, nextCursor = null)
    }

    /** Periodic sync while the app is on screen: sends the queue without waiting for backoff, then pulls. */
    suspend fun syncNow() {
        flushQueue(force = true)
        pullOrKeepCache()
    }

    /** What to do first is on top: started work, then by priority and due time. */
    fun cachedTasks(): List<WorkerTask> = savedNames().let { data -> store.tasks().map { it.withNames(data) } }.sortedWith(
        compareBy<WorkerTask> { it.status != "IN_PROGRESS" }
            .thenBy { PRIORITIES.indexOf(it.priority).let { at -> if (at < 0) PRIORITIES.size else at } }
            .thenBy(nullsLast()) { it.dueAt }
            .thenBy { it.title },
    )

    /**
     * Takes the next free task from the common queue, e.g. the rest of a partly received line.
     * Online only: two workers must not get the same task.
     */
    suspend fun takeNextTask(type: String? = null): WorkerTask {
        return try {
            // Where the worker had tasks last; on a new terminal, the only warehouse open to them.
            rememberWarehouse()
            val warehouseId = store.warehouse()
                ?: online.myWarehouses().singleOrNull()
                ?: throw ApiException("Неизвестно, на каком складе вы работаете. Попросите руководителя назначить первое задание")
            online.takeNextTask(warehouseId, type).also { store.upsertIfNoOpenOps(it) }.let(::named)
        } catch (err: ApiException) {
            if (err.statusCode == 404) throw ApiException("Свободных заданий сейчас нет", 404)
            throw err
        } catch (_: IOException) {
            throw ApiException("Взять новое задание можно только при связи с сервером")
        }
    }

    /** Refused actions, and queued ones that have already failed at least once, for the worker to see. */
    fun problems(): List<OutboxOp> =
        store.rejected() + store.pending(SyncEngine.MAX_BATCH).filter { it.attempts > 0 }

    /** The worker has read the refusal. Queued (not refused) actions cannot be dropped. */
    fun dismissRejected(opId: String) = store.transaction {
        if (store.rejected().any { it.opId == opId }) store.complete(opId)
    }

    suspend fun refreshTask(taskId: String): WorkerTask {
        return try {
            named(online.refreshTask(taskId).also { store.upsertIfNoOpenOps(it) })
        } catch (_: IOException) {
            val saved = cached(taskId)
            // The saved copy is the damaged one: showing it again in silence looks like a button that does nothing.
            if (loadingPlanProblem(saved) != null) {
                throw ApiException("Нет связи с сервером, схема погрузки не обновлена. Повторите, когда связь появится")
            }
            named(saved)
        }
    }

    suspend fun claimTask(taskId: String): WorkerTask {
        return try {
            // Cached at once: the following start reads the task from the device.
            named(online.claimTask(taskId).also { store.upsertIfNoOpenOps(it) })
        } catch (_: IOException) {
            throw ApiException("Бронирование задания требует связи с сервером")
        }
    }

    suspend fun startTask(taskId: String): WorkerTask = act(taskId, TYPE_START, buildJsonObject {
        put("taskId", taskId)
    }) { task ->
        requireStatus(task, "ASSIGNED", "начать")
        task.copy(status = "IN_PROGRESS", startedAt = isoNow())
    }

    suspend fun completeTask(
        taskId: String,
        notes: String? = null,
        evidence: CompletionEvidence = CompletionEvidence(),
    ): WorkerTask {
        val cleanNotes = notes?.trim()?.takeIf { it.isNotEmpty() }
        val receipt = cached(taskId).type == "RECEIVE"
        // A serial number names one unit.
        val quantity = if (receipt && evidence.serialNumber != null) 1 else evidence.quantity
        return act(taskId, TYPE_COMPLETE, buildJsonObject {
            put("taskId", taskId)
            cleanNotes?.let { put("notes", it) }
            evidence.inventoryItemId?.let { put("inventoryItemId", it) }
            evidence.productId?.let { put("productId", it) }
            evidence.cellId?.let { put("cellId", it) }
            quantity?.let { put("quantity", it) }
            if (receipt) {
                evidence.lotNumber?.let { put("lotNumber", it) }
                evidence.serialNumber?.let { put("serialNumber", it) }
                evidence.expiryDate?.let { put("expiryDate", it) }
            }
            evidence.expectedQuantity?.let { put("expectedQuantity", it) }
        }) { task ->
            requireStatus(task, "IN_PROGRESS", "завершить")
            missingEvidenceError(task.type, task.productId, evidence, task.metadata["inventoryItemId"])?.let { throw ApiException(it) }
            task.copy(status = "COMPLETED", completedAt = isoNow(), notes = cleanNotes ?: task.notes)
        }
    }

    suspend fun failTask(taskId: String, reason: String): WorkerTask {
        val trimmed = reason.trim()
        if (trimmed.isEmpty()) throw ApiException("Укажите причину ошибки задания")
        return act(taskId, TYPE_FAIL, buildJsonObject {
            put("taskId", taskId)
            put("notes", trimmed)
        }) { task ->
            requireStatus(task, "IN_PROGRESS", "отметить ошибку")
            task.copy(status = "FAILED", notes = trimmed)
        }
    }

    /** Counts shown to the worker: how much is waiting for the network and how much was refused. */
    fun counts(): OutboxCounts = store.counts()

    /** Sends queued actions first, so the server sees them before the pull. */
    private suspend fun flushQueue(force: Boolean = false) {
        if (engine.flush(force).outcome == SyncOutcome.AUTH_REQUIRED) {
            throw SessionExpiredException("Сессия истекла. Войдите снова")
        }
    }

    private suspend fun pullOrKeepCache() {
        try {
            engine.pullTasks()
        } catch (_: IOException) {
            // Offline: keep the cache. The screen shows the counts so the worker knows.
        } catch (_: IllegalArgumentException) {
            // Not JSON (captive portal page): keep the cache.
        } catch (err: ApiException) {
            val code = err.statusCode
            if (code == null || code >= 500 || code == 408 || code == 429) return
            throw err
        }
    }

    private suspend fun act(
        taskId: String,
        type: String,
        payload: JsonObject,
        transform: (WorkerTask) -> WorkerTask,
    ): WorkerTask {
        val current = cached(taskId)
        val next = transform(current)
        val op = store.transaction {
            store.upsertTask(next)
            store.enqueue(
                NewOp(type = type, taskId = taskId, payloadJson = payload.toString(), occurredAt = isoNow()),
                clockMs(),
            )
        }

        // Scheduled before sending: if the process dies during the request, the queue still goes out.
        requestSync()
        val report = engine.flush()
        if (report.outcome == SyncOutcome.AUTH_REQUIRED) {
            throw SessionExpiredException("Сессия истекла. Войдите снова: действие сохранено на устройстве")
        }
        val refused = store.rejected().firstOrNull { it.opId == op.opId }
        if (refused != null) {
            // A refused action leaves the server row unchanged, so a delta pull would not return it.
            // Put back the copy from before the action, then try to refresh the task from the server.
            store.transaction { store.upsertTask(current) }
            runCatching { refreshTask(taskId) }
            throw ApiException(refused.errorMessage ?: "Сервер отклонил действие с заданием")
        }
        return named(next)
    }

    /**
     * Finished tasks come back with every pull and would fill the list during a shift.
     */
    private fun dropFinished() = store.transaction {
        val open = store.taskIdsWithOpenOps()
        store.deleteTasks(store.tasks().filter { it.status in FINISHED && it.id !in open }.map(WorkerTask::id))
    }

    private fun rememberWarehouse() {
        val current = store.tasks().firstOrNull { it.warehouseId.isNotBlank() }?.warehouseId ?: return
        if (current != store.warehouse()) store.setWarehouse(current)
    }

    @Volatile
    private var parsed: Pair<String, TaskData?>? = null

    private fun named(task: WorkerTask): WorkerTask = task.withNames(savedNames())

    private fun savedNames(): TaskData? {
        val text = store.taskData() ?: return null
        return (parsed?.takeIf { it.first == text } ?: (text to parseTaskData(text)).also { parsed = it }).second
    }

    private fun cached(taskId: String): WorkerTask =
        store.tasks().firstOrNull { it.id == taskId }
            ?: throw ApiException("Задание не найдено на устройстве. Обновите список заданий")

    private fun requireStatus(task: WorkerTask, expected: String, action: String) {
        if (task.status != expected) {
            throw ApiException("Нельзя $action это задание: его состояние изменилось. Обновите список заданий")
        }
    }

    private fun isoNow(): String = Instant.ofEpochMilli(clockMs()).toString()

    private fun LocalStore.upsertIfNoOpenOps(task: WorkerTask) {
        if (task.id !in taskIdsWithOpenOps()) upsertTask(task)
    }

    private companion object {
        val PRIORITIES = listOf("URGENT", "HIGH", "NORMAL", "LOW")
        val FINISHED = setOf("COMPLETED", "FAILED", "CANCELLED")
        const val TYPE_START = "TASK_START"
        const val TYPE_COMPLETE = "TASK_COMPLETE"
        const val TYPE_FAIL = "TASK_FAIL"
    }
}

/** Worker-facing status line for the task list; null when everything is sent. */
fun syncNoticeText(counts: OutboxCounts): String? = when {
    counts.rejected > 0 ->
        "Сервер отклонил действий: ${counts.rejected}. Сверьте задания и сообщите руководителю."
    counts.pending > 0 ->
        "Не отправлено действий: ${counts.pending}. Отправим автоматически, когда появится связь."
    else -> null
}

/**
 * What the worker scanned for a task. The server posts the stock movement from it: RECEIVE needs
 * a cell and a quantity, PUT_AWAY an item, a cell and a quantity, COUNT an item and a counted quantity.
 */
data class CompletionEvidence(
    val inventoryItemId: String? = null,
    val productId: String? = null,
    val cellId: String? = null,
    val quantity: Int? = null,
    /** COUNT: stock the worker saw at scan time; the server refuses the count if stock has changed. */
    val expectedQuantity: Int? = null,
    /** RECEIVE: what the scanned code says about the goods. */
    val lotNumber: String? = null,
    val serialNumber: String? = null,
    val expiryDate: String? = null,
) {
    /**
     * Adds what one scan proved. A cell scan sets only the cell and keeps the item. A product scan sets
     * the item only when exactly one stock line fits the task's cell and the scanned lot or serial;
     * otherwise it clears the earlier item.
     */
    fun withScan(
        scan: com.wmsplatform.api.ServerScanResult?,
        task: WorkerTask? = null,
        parsed: ParsedScanCode? = null,
    ): CompletionEvidence = when {
        scan == null -> this
        scan.matchType == "CELL" ->
            if (scan.cellId != null && scan.cellId == otherEndOf(task)) this else copy(cellId = scan.cellId)
        scan.matchType == "PRODUCT" -> {
            val sourceCell = when (task?.type) {
                "PUT_AWAY", "PICK", "TRANSFER", "REPLENISH" -> task.fromCellId
                "COUNT" -> task.fromCellId ?: task.toCellId ?: cellId
                else -> null
            }
            val fitting = scan.inventoryItems.filter {
                (sourceCell == null || it.cellId == sourceCell) &&
                    (parsed?.lotNumber == null || it.lotNumber == null || it.lotNumber == parsed.lotNumber) &&
                    (parsed?.serialNumber == null || it.serialNumber == null || it.serialNumber == parsed.serialNumber)
            }
            // The row the task was made for wins over another row the same barcode could mean.
            val item = fitting.firstOrNull { it.id == task?.metadata?.get("inventoryItemId") }
                ?: fitting.singleOrNull()
            val receipt = task?.type == "RECEIVE"
            // A plain barcode scanned after the full code of the same product keeps what the code said.
            val same = productId == scan.product?.id
            copy(
                productId = scan.product?.id,
                inventoryItemId = item?.id,
                expectedQuantity = item?.quantity?.toInt(),
                lotNumber = if (receipt) parsed?.lotNumber ?: lotNumber.takeIf { same } else null,
                serialNumber = if (receipt) parsed?.serialNumber ?: serialNumber.takeIf { same } else null,
                expiryDate = if (receipt) isoExpiryDate(parsed?.expiryDate) ?: expiryDate.takeIf { same } else null,
            )
        }
        else -> this
    }

    /** The server reads cellId as the destination for receipt and put-away, and as the source for moves. */
    private fun otherEndOf(task: WorkerTask?): String? = when (task?.type) {
        "RECEIVE", "PUT_AWAY" -> task.fromCellId
        "TRANSFER", "REPLENISH" -> task.toCellId
        else -> null
    }
}

/** GS1 AI 17 is YYMMDD, day 00 meaning the end of the month; QR codes may carry an ISO date. */
fun isoExpiryDate(raw: String?): String? = runCatching {
    val text = raw!!.trim()
    if (text.length == 6 && text.all(Char::isDigit)) {
        // shortcut: the century is always 20xx; GS1's sliding window matters only for dates before 2000.
        val month = YearMonth.of(2000 + text.take(2).toInt(), text.substring(2, 4).toInt())
        val day = text.drop(4).toInt()
        (if (day == 0) month.atEndOfMonth() else month.atDay(day)).toString()
    } else {
        LocalDate.parse(text).toString()
    }
}.getOrNull()

/** Same checks the server makes, so the worker sees a missing scan before anything is queued. */
fun missingEvidenceError(
    type: String,
    taskProductId: String?,
    evidence: CompletionEvidence,
    taskItemId: String? = null,
): String? = when (type) {
    "RECEIVE" -> when {
        taskProductId == null && evidence.productId == null -> "Отсканируйте товар приёмки"
        evidence.cellId == null -> "Отсканируйте ячейку приёмки"
        else -> null
    }
    "PUT_AWAY" -> when {
        evidence.inventoryItemId == null && taskItemId == null -> "Отсканируйте товар для размещения"
        evidence.cellId == null -> "Отсканируйте ячейку размещения"
        else -> null
    }
    "COUNT" -> when {
        evidence.inventoryItemId == null -> "Отсканируйте пересчитываемый товар"
        evidence.expectedQuantity == null -> "Отсканируйте товар перед пересчётом"
        evidence.quantity == null -> "Укажите пересчитанное количество"
        else -> null
    }
    else -> null
}
