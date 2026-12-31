package com.wmsplatform.data

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.TaskPage
import com.wmsplatform.api.WmsApi
import com.wmsplatform.api.WorkerTask

/** Single actionable verification step displayed while a task is IN_PROGRESS. */
data class TaskChecklistItem(
    val id: String,
    val title: String,
    val detail: String?,
)

/** Execution stage derived from server task status. */
enum class TaskWorkflowStage {
    READY_TO_CLAIM,
    READY_TO_START,
    IN_PROGRESS,
    COMPLETED,
    FAILED,
    CANCELLED,
}

val COMMON_FAILURE_REASONS = listOf(
    "Товар не найден в ячейке",
    "Недостача количества",
    "Повреждение товара / упаковки",
    "Ячейка занята или недоступна",
    "Несоответствие штрихкода",
    "Другая причина",
)

/** The likely reason goes first: for a receipt that is a shortage, and there is no cell to look in yet. */
fun failureReasonsFor(type: String): List<String> = if (type == "RECEIVE") {
    listOf("Недостача количества") + (COMMON_FAILURE_REASONS - "Недостача количества" - "Товар не найден в ячейке")
} else {
    COMMON_FAILURE_REASONS
}

/** Whether the server makes a new free task from the undone part (createRemainderTask on the server). */
fun leavesRemainder(task: WorkerTask): Boolean {
    val namesItem = task.metadata["inventoryItemId"] != null
    return when (task.type) {
        "RECEIVE" -> task.orderId != null
        "PUT_AWAY" -> namesItem
        "PICK" -> namesItem && task.orderId != null
        else -> false
    }
}

private val UUID_TEXT = Regex("[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")

/** What a person can read of a reference: its name, or the id itself when it is a code and not a UUID. */
private fun readable(name: String?, id: String?): String? = name ?: id?.takeUnless(UUID_TEXT::matches)

fun fromCellName(task: WorkerTask): String? = readable(task.metadata["fromCellCode"], task.fromCellId)

fun toCellName(task: WorkerTask): String? = readable(task.metadata["toCellCode"], task.toCellId)

fun productLabel(task: WorkerTask): String? =
    listOfNotNull(task.metadata["productName"], task.metadata["sku"]).distinct().joinToString(", ").ifBlank { null }
        ?: readable(null, task.productId)

fun orderLabel(task: WorkerTask): String? = readable(task.metadata["orderNumber"], task.orderId)

fun workflowStageOf(status: String): TaskWorkflowStage = when (status) {
    "PENDING" -> TaskWorkflowStage.READY_TO_CLAIM
    "ASSIGNED" -> TaskWorkflowStage.READY_TO_START
    "IN_PROGRESS" -> TaskWorkflowStage.IN_PROGRESS
    "COMPLETED" -> TaskWorkflowStage.COMPLETED
    "FAILED" -> TaskWorkflowStage.FAILED
    "CANCELLED" -> TaskWorkflowStage.CANCELLED
    else -> TaskWorkflowStage.READY_TO_START
}

/** Builds step-by-step warehouse execution checklist tailored to the task type and server fields. */
fun buildTaskSteps(task: WorkerTask): List<TaskChecklistItem> {
    val qtyText = task.quantity?.let { formatStepQuantity(it) }
    val zoneHint = task.metadata["zone"]?.let { "Зона: $it" }
    val skuHint = productLabel(task)?.let { "Товар: $it" }
    val fromHint = fromCellName(task)?.let { "Взять из ячейки $it" } ?: zoneHint
    val toHint = toCellName(task)?.let { "Поставить в ячейку $it" }
    val orderHint = orderLabel(task)?.let { "Заказ: $it" }

    return when (task.type) {
        "PICK" -> listOf(
            TaskChecklistItem("locate_cell", "Подойти к ячейке отбора", fromHint),
            TaskChecklistItem(
                "verify_sku",
                "Сверить товар для отбора",
                skuHint ?: task.title,
            ),
            TaskChecklistItem(
                "pick_qty",
                "Отобрать требуемое количество",
                qtyText?.let { "Количество: $it" } ?: "Сверьте количество по заданию",
            ),
        )
        "PACK" -> listOf(
            TaskChecklistItem("check_items", "Проверить комплектность заказа", orderHint),
            TaskChecklistItem(
                "pack_qty",
                "Упаковать и промаркировать грузоместо",
                qtyText?.let { "Единиц: $it" },
            ),
        )
        "RECEIVE" -> listOf(
            TaskChecklistItem("check_delivery", "Отсканировать товар поставки", skuHint ?: orderHint ?: task.title),
            TaskChecklistItem(
                "check_qty",
                "Проверить количество и целостность упаковки",
                qtyText?.let { "Ожидается: $it" },
            ),
            TaskChecklistItem("confirm_zone", "Отсканировать ячейку, куда ставите товар", toHint ?: zoneHint),
        )
        "PUT_AWAY" -> listOf(
            TaskChecklistItem("take_goods", "Забрать товар из зоны приёмки", fromHint ?: skuHint),
            TaskChecklistItem("move_to_cell", "Переместить в ячейку хранения", toHint ?: "Выберите ячейку и отсканируйте её"),
            TaskChecklistItem(
                "place_qty",
                "Разместить и подтвердить остаток",
                qtyText?.let { "Количество: $it" },
            ),
        )
        "TRANSFER", "REPLENISH" -> listOf(
            TaskChecklistItem("take_source", "Взять товар из ячейки-источника", fromHint ?: skuHint),
            TaskChecklistItem(
                "move_target",
                "Доставить в целевую ячейку",
                listOfNotNull(toHint, qtyText?.let { "Количество: $it" }).joinToString(" · ").ifBlank { null },
            ),
            TaskChecklistItem("confirm_move", "Подтвердить перемещение остатка", skuHint),
        )
        "COUNT" -> listOf(
            TaskChecklistItem("reach_cell", "Подойти к инвентаризируемой ячейке", fromHint ?: toHint ?: zoneHint),
            TaskChecklistItem("count_actual", "Выполнить фактический пересчёт", listOfNotNull(skuHint, qtyText?.let { "Ожидается: $it" }).joinToString(" · ").ifBlank { null }),
        )
        "INSPECT" -> listOf(
            TaskChecklistItem("inspect_target", "Осмотреть товар и упаковку", skuHint ?: task.title),
            TaskChecklistItem("record_verdict", "Зафиксировать результат проверки", qtyText?.let { "Проверено: $it" }),
        )
        "SHIP", "LOAD" -> listOf(
            TaskChecklistItem("prepare", "Сверить заказ и грузовые места", orderHint ?: task.title),
            TaskChecklistItem("execute", if (task.type == "SHIP") "Передать груз водителю" else "Загрузить машину", qtyText?.let { "Количество: $it" }),
        )
        else -> listOf(
            TaskChecklistItem("prepare", "Сверить задание", listOfNotNull(fromHint, toHint, skuHint).joinToString(" · ").ifBlank { null }),
            TaskChecklistItem("execute", "Выполнить операцию", qtyText?.let { "Количество: $it" }),
        )
    }
}

/** Replaces the matching task in the list or prepends it when absent. */
fun applyTaskUpdate(tasks: List<WorkerTask>, updated: WorkerTask): List<WorkerTask> {
    var replaced = false
    val next = tasks.map { item ->
        if (item.id == updated.id) {
            replaced = true
            updated
        } else {
            item
        }
    }
    return if (replaced) next else listOf(updated) + next
}

/** Coordinates worker task loading and server-validated lifecycle transitions via SessionManager. */
class TaskWorkflowController(
    private val api: WmsApi,
    private val sessionManager: SessionManager,
) {
    suspend fun loadMyTasks(
        cursor: String? = null,
        limit: Int? = null,
        search: String? = null,
    ): TaskPage {
        return sessionManager.withValidSession { baseUrl, token ->
            api.myTasks(baseUrl, token, cursor = cursor, limit = limit, search = search)
        }
    }

    suspend fun refreshTask(taskId: String): WorkerTask {
        return sessionManager.withValidSession { baseUrl, token ->
            api.getTask(baseUrl, token, taskId)
        }
    }

    suspend fun claimTask(taskId: String): WorkerTask {
        return sessionManager.withValidSession { baseUrl, token ->
            api.claimTask(baseUrl, token, taskId)
        }
    }

    suspend fun myWarehouses(): List<String> =
        sessionManager.withValidSession { baseUrl, token -> api.myWarehouses(baseUrl, token) }

    suspend fun takeNextTask(warehouseId: String, type: String?): WorkerTask {
        return sessionManager.withValidSession { baseUrl, token ->
            api.autoAssign(baseUrl, token, warehouseId, type)
        }
    }

    suspend fun startTask(taskId: String): WorkerTask {
        return sessionManager.withValidSession { baseUrl, token ->
            api.startTask(baseUrl, token, taskId)
        }
    }

    suspend fun completeTask(taskId: String, notes: String? = null): WorkerTask {
        return sessionManager.withValidSession { baseUrl, token ->
            api.completeTask(baseUrl, token, taskId, notes)
        }
    }

    suspend fun failTask(taskId: String, reason: String): WorkerTask {
        val trimmed = reason.trim()
        if (trimmed.isEmpty()) {
            throw ApiException("Укажите причину ошибки задания")
        }
        return sessionManager.withValidSession { baseUrl, token ->
            api.failTask(baseUrl, token, taskId, trimmed)
        }
    }
}

private fun formatStepQuantity(value: Double): String {
    return if (value % 1.0 == 0.0) value.toInt().toString() else value.toString()
}
