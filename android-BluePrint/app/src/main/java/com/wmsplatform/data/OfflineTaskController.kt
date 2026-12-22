package com.wmsplatform.data

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.TaskPage
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.offline.LocalStore
import com.wmsplatform.offline.NewOp
import com.wmsplatform.offline.OutboxCounts
import com.wmsplatform.offline.SyncEngine
import com.wmsplatform.offline.SyncOutcome
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.IOException
import java.time.Instant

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
        val needle = search?.trim()?.lowercase().orEmpty()
        val items = store.tasks().filter { needle.isEmpty() || it.title.lowercase().contains(needle) }
        return TaskPage(items = items, nextCursor = null)
    }

    suspend fun refreshTask(taskId: String): WorkerTask {
        return try {
            online.refreshTask(taskId).also { store.upsertIfNoOpenOps(it) }
        } catch (_: IOException) {
            cached(taskId)
        }
    }

    suspend fun claimTask(taskId: String): WorkerTask {
        return try {
            online.claimTask(taskId)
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
        return act(taskId, TYPE_COMPLETE, buildJsonObject {
            put("taskId", taskId)
            cleanNotes?.let { put("notes", it) }
            evidence.inventoryItemId?.let { put("inventoryItemId", it) }
            evidence.productId?.let { put("productId", it) }
            evidence.cellId?.let { put("cellId", it) }
            evidence.quantity?.let { put("quantity", it) }
            evidence.expectedQuantity?.let { put("expectedQuantity", it) }
        }) { task ->
            requireStatus(task, "IN_PROGRESS", "завершить")
            missingEvidenceError(task.type, task.productId, evidence)?.let { throw ApiException(it) }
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
    private suspend fun flushQueue() {
        if (engine.flush().outcome == SyncOutcome.AUTH_REQUIRED) {
            throw SessionExpiredException("Сессия истекла. Войдите снова")
        }
    }

    private suspend fun pullOrKeepCache() {
        try {
            engine.pullTasks()
        } catch (_: IOException) {
            // Offline: keep the cache. The screen shows the counts so the worker knows.
        } catch (err: ApiException) {
            if (err.statusCode == null || err.statusCode >= 500) return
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

        val report = engine.flush()
        if (report.outcome == SyncOutcome.AUTH_REQUIRED) {
            throw SessionExpiredException("Сессия истекла. Войдите снова: действие сохранено на устройстве")
        }
        if (report.outcome != SyncOutcome.SYNCED) requestSync()
        val refused = store.rejected().firstOrNull { it.opId == op.opId }
        if (refused != null) {
            // A refused action leaves the server row unchanged, so a delta pull would not return it.
            // Put back the copy from before the action, then try to refresh the task from the server.
            store.transaction { store.upsertTask(current) }
            runCatching { refreshTask(taskId) }
            throw ApiException(refused.errorMessage ?: "Сервер отклонил действие с заданием")
        }
        return next
    }

    private fun cached(taskId: String): WorkerTask =
        store.tasks().firstOrNull { it.id == taskId }
            ?: throw ApiException("Задание не найдено на устройстве. Обновите список заданий")

    private fun requireStatus(task: WorkerTask, expected: String, action: String) {
        if (task.status != expected) {
            throw ApiException("Нельзя $action задание в статусе ${task.status}")
        }
    }

    private fun isoNow(): String = Instant.ofEpochMilli(clockMs()).toString()

    private fun LocalStore.upsertIfNoOpenOps(task: WorkerTask) {
        if (task.id !in taskIdsWithOpenOps()) upsertTask(task)
    }

    private companion object {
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
) {
    /**
     * Adds what one scan proved. A cell scan sets only the cell and keeps the item. A product scan sets
     * the item only when there is exactly one stock line; otherwise it clears the earlier item.
     */
    fun withScan(scan: com.wmsplatform.api.ServerScanResult?): CompletionEvidence = when {
        scan == null -> this
        scan.matchType == "CELL" -> copy(cellId = scan.cellId)
        scan.matchType == "PRODUCT" -> copy(
            productId = scan.product?.id,
            inventoryItemId = scan.inventoryItems.singleOrNull()?.id,
            expectedQuantity = scan.inventoryItems.singleOrNull()?.quantity?.toInt(),
        )
        else -> this
    }
}

/** Same checks the server makes, so the worker sees a missing scan before anything is queued. */
fun missingEvidenceError(type: String, taskProductId: String?, evidence: CompletionEvidence): String? = when (type) {
    "RECEIVE" -> when {
        taskProductId == null && evidence.productId == null -> "Отсканируйте товар приёмки"
        evidence.cellId == null -> "Отсканируйте ячейку приёмки"
        else -> null
    }
    "PUT_AWAY" -> when {
        evidence.inventoryItemId == null -> "Отсканируйте товар для размещения"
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
