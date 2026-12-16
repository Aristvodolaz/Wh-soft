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
    val skuHint = task.metadata["sku"] ?: task.productId?.let { "Товар ID: $it" }
    val fromHint = task.fromCellId?.let { "Ячейка-источник: $it" } ?: zoneHint
    val toHint = task.toCellId?.let { "Целевая ячейка: $it" }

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
            TaskChecklistItem("check_items", "Проверить комплектность заказа", task.orderId?.let { "Заказ ID: $it" }),
            TaskChecklistItem(
                "pack_qty",
                "Упаковать и промаркировать грузоместо",
                qtyText?.let { "Единиц: $it" },
            ),
        )
        "RECEIVE" -> listOf(
            TaskChecklistItem("check_delivery", "Сверить поставку с заданием", task.orderId?.let { "Заказ ID: $it" } ?: task.title),
            TaskChecklistItem(
                "check_qty",
                "Проверить количество и целостность упаковки",
                qtyText?.let { "Ожидается: $it" },
            ),
            TaskChecklistItem("confirm_zone", "Подтвердить размещение в зоне приёмки", toHint ?: zoneHint),
        )
        "PUT_AWAY" -> listOf(
            TaskChecklistItem("take_goods", "Забрать товар из зоны приёмки", fromHint ?: skuHint),
            TaskChecklistItem("move_to_cell", "Переместить в ячейку хранения", toHint ?: "Проверьте адрес ячейки"),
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
        else -> listOf(
            TaskChecklistItem("prepare", "Проверить реквизиты задания", listOfNotNull(fromHint, toHint, skuHint).joinToString(" · ").ifBlank { null }),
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
