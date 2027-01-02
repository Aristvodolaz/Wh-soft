package com.wmsplatform.data

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.ServerScanResult
import com.wmsplatform.api.WmsApi
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.scanner.ParsedScanCode
import com.wmsplatform.scanner.ScanCodeFormat
import com.wmsplatform.scanner.ScanTargetKind
import com.wmsplatform.scanner.parseScanCode
import java.io.IOException
import java.util.Locale

enum class TaskScanStatus {
    MATCHED,
    MISMATCH,
    INFO,
}

/** Result of scanning a barcode or QR code inside an active task. */
data class TaskScanOutcome(
    val status: TaskScanStatus,
    val headline: String,
    val details: String,
    val parsedCode: ParsedScanCode,
    val serverResult: ServerScanResult?,
    val matchedStepIds: List<String>,
    val auditNote: String?,
    /** Makes every scan a new value: the same code scanned twice must sound twice. */
    val scannedAt: Long = System.nanoTime(),
)

/** Result of standalone lookup via /inventory/scan or task QR code. */
data class QuickScanOutcome(
    val parsedCode: ParsedScanCode,
    val serverResult: ServerScanResult?,
    val resolvedTask: WorkerTask?,
)

private val PRODUCT_STEP_IDS = setOf(
    "verify_sku",
    "take_goods",
    "take_source",
    "check_delivery",
    "inspect_target",
    "check_items",
    "prepare",
)

private val CELL_STEP_IDS = setOf(
    "locate_cell",
    "move_to_cell",
    "confirm_zone",
    "move_target",
    "reach_cell",
    "take_source",
    "prepare",
)

/** Validates a server scan result against the active task's expected product/cell and QR constraints. */
fun verifyScanForTask(
    task: WorkerTask,
    parsed: ParsedScanCode,
    result: ServerScanResult,
): TaskScanOutcome {
    if (parsed.expectedKind == ScanTargetKind.PRODUCT && result.matchType != "PRODUCT") {
        return TaskScanOutcome(
            status = TaskScanStatus.MISMATCH,
            headline = "Ожидался товар, а найдена ячейка ${result.cellCode.orEmpty()}",
            details = "Отсканируйте штрихкод или QR-код товара",
            parsedCode = parsed,
            serverResult = result,
            matchedStepIds = emptyList(),
            auditNote = null,
        )
    }

    if (parsed.expectedKind == ScanTargetKind.CELL && result.matchType != "CELL") {
        return TaskScanOutcome(
            status = TaskScanStatus.MISMATCH,
            headline = "Ожидалась ячейка, а найден товар ${result.product?.sku.orEmpty()}",
            details = "Отсканируйте штрихкод или QR-код ячейки",
            parsedCode = parsed,
            serverResult = result,
            matchedStepIds = emptyList(),
            auditNote = null,
        )
    }

    val allStepIds = buildTaskSteps(task).map { it.id }

    return when (result.matchType) {
        "PRODUCT" -> verifyProductScan(task, parsed, result, allStepIds)
        "CELL" -> verifyCellScan(task, parsed, result, allStepIds)
        else -> TaskScanOutcome(
            status = TaskScanStatus.INFO,
            headline = "Код прочитан, но это не товар и не ячейка",
            details = parsed.lookupCode,
            parsedCode = parsed,
            serverResult = result,
            matchedStepIds = emptyList(),
            auditNote = null,
        )
    }
}

private fun verifyProductScan(
    task: WorkerTask,
    parsed: ParsedScanCode,
    result: ServerScanResult,
    allStepIds: List<String>,
): TaskScanOutcome {
    val product = result.product
        ?: return TaskScanOutcome(
            status = TaskScanStatus.INFO,
            headline = "Товар не найден. Обновите список заданий",
            details = parsed.lookupCode,
            parsedCode = parsed,
            serverResult = result,
            matchedStepIds = emptyList(),
            auditNote = null,
        )

    val expectedProductId = task.productId?.trim()?.takeIf { it.isNotEmpty() }
    val expectedSku = task.metadata["sku"]?.trim()?.takeIf { it.isNotEmpty() }

    if (expectedProductId != null && product.id != expectedProductId) {
        return TaskScanOutcome(
            status = TaskScanStatus.MISMATCH,
            headline = "Неверный товар: ${product.name} (${product.sku})",
            details = "По заданию нужен другой товар" + productLabel(task)?.let { ": $it" }.orEmpty(),
            parsedCode = parsed,
            serverResult = result,
            matchedStepIds = emptyList(),
            auditNote = null,
        )
    }

    // The article is compared only when the task has no product id: a renamed article is still the same product.
    if (expectedProductId == null && expectedSku != null && !product.sku.trim().equals(expectedSku, ignoreCase = true)) {
        return TaskScanOutcome(
            status = TaskScanStatus.MISMATCH,
            headline = "Неверный товар: ${product.sku}",
            details = "По заданию нужен товар: $expectedSku",
            parsedCode = parsed,
            serverResult = result,
            matchedStepIds = emptyList(),
            auditNote = null,
        )
    }

    val availableSum = result.inventoryItems.sumOf { it.availableQuantity }
    val qrExtra = buildList {
        parsed.lotNumber?.let { add("партия $it") }
        parsed.serialNumber?.let { add("серийный номер $it") }
        parsed.expiryDate?.let { add("срок $it") }
    }
    val details = buildList {
        add("Артикул: ${product.sku}")
        if (task.type == "RECEIVE" && parsed.serialNumber != null) add("Серийный товар: будет принята 1 шт.")
        product.barcode?.takeIf { it.isNotBlank() }?.let { add("Штрихкод: $it") }
        if (result.offline) {
            add("Без связи: проверено по данным задания")
        } else {
            add("Доступно на складе: ${formatScanQty(availableSum)} ${product.unit}")
        }
        if (qrExtra.isNotEmpty()) add("В коде: ${qrExtra.joinToString(", ")}")
    }.joinToString(" · ")

    val note = buildString {
        append("Скан товара ${product.sku}")
        if (qrExtra.isNotEmpty()) {
            append(" (")
            append(qrExtra.joinToString(", "))
            append(")")
        }
    }

    return TaskScanOutcome(
        status = TaskScanStatus.MATCHED,
        headline = "Товар подтверждён: ${product.name}",
        details = details,
        parsedCode = parsed,
        serverResult = result,
        matchedStepIds = allStepIds.filter { PRODUCT_STEP_IDS.contains(it) },
        auditNote = note,
    )
}

private fun verifyCellScan(
    task: WorkerTask,
    parsed: ParsedScanCode,
    result: ServerScanResult,
    allStepIds: List<String>,
): TaskScanOutcome {
    val cellCode = result.cellCode.orEmpty().ifBlank { parsed.lookupCode }
    val expectedCellIds = listOfNotNull(task.fromCellId, task.toCellId)
        .map { it.trim() }
        .filter { it.isNotEmpty() }
    // The cell id itself matters for an empty cell: it has no stock rows to compare.
    val foundCellIds = (listOf(result.cellId) + result.inventoryItems.map { it.cellId })
        .mapNotNull { it?.trim() }.filter { it.isNotEmpty() }

    // A put-away from the dock names only the source: the worker picks the place, the server checks it.
    val anyDestination = task.type == "PUT_AWAY" && task.toCellId.isNullOrBlank() && task.metadata["toCellCode"] == null
    if (!anyDestination && expectedCellIds.isNotEmpty() && foundCellIds.isNotEmpty() && foundCellIds.none { expectedCellIds.contains(it) }) {
        return TaskScanOutcome(
            status = TaskScanStatus.MISMATCH,
            headline = "Неверная ячейка: $cellCode",
            details = expectedCells(task),
            parsedCode = parsed,
            serverResult = result,
            matchedStepIds = emptyList(),
            auditNote = null,
        )
    }

    val expectedCellCodes = listOfNotNull(
        task.metadata["fromCellCode"],
        task.metadata["toCellCode"],
        task.metadata["cellCode"],
        task.metadata["cell"],
    ).map { it.trim().uppercase(Locale.ROOT) }.filter { it.isNotEmpty() }

    // Codes repeat between zones, so ids decide when both sides have them.
    val idsCompared = expectedCellIds.isNotEmpty() && foundCellIds.isNotEmpty()
    if (!anyDestination && !idsCompared && expectedCellCodes.isNotEmpty() && !expectedCellCodes.contains(cellCode.uppercase(Locale.ROOT))) {
        return TaskScanOutcome(
            status = TaskScanStatus.MISMATCH,
            headline = "Неверная ячейка: $cellCode",
            details = "По заданию нужна ячейка: ${expectedCellCodes.joinToString(" или ")}",
            parsedCode = parsed,
            serverResult = result,
            matchedStepIds = emptyList(),
            auditNote = null,
        )
    }

    val expectedZone = task.metadata["zone"]?.trim()?.takeIf { it.isNotEmpty() }
    val actualZone = result.zoneCode?.trim()?.takeIf { it.isNotEmpty() }
    if (expectedZone != null && actualZone != null && !expectedZone.equals(actualZone, ignoreCase = true)) {
        return TaskScanOutcome(
            status = TaskScanStatus.MISMATCH,
            headline = "Ячейка $cellCode в другой зоне ($actualZone)",
            details = "По заданию нужна зона: $expectedZone",
            parsedCode = parsed,
            serverResult = result,
            matchedStepIds = emptyList(),
            auditNote = null,
        )
    }

    val itemCount = result.inventoryItems.size
    val zoneLabel = actualZone?.let { " · Зона: $it" }.orEmpty()
    return TaskScanOutcome(
        status = TaskScanStatus.MATCHED,
        headline = "Ячейка подтверждена: $cellCode",
        details = "Позиций в ячейке: $itemCount$zoneLabel",
        parsedCode = parsed,
        serverResult = result,
        matchedStepIds = allStepIds.filter { CELL_STEP_IDS.contains(it) },
        auditNote = "Скан ячейки $cellCode${actualZone?.let { " (зона $it)" }.orEmpty()}",
    )
}

private fun expectedCells(task: WorkerTask): String {
    val codes = listOfNotNull(fromCellName(task), toCellName(task))
    return if (codes.isEmpty()) "По заданию нужна другая ячейка" else "По заданию нужна ячейка: ${codes.joinToString(" или ")}"
}

/** Coordinates barcode / QR scanning against GET /inventory/scan and GET /tasks/:id. */
class ScanController(
    private val api: WmsApi,
    private val sessionManager: SessionManager,
    /** Saved taskData JSON, used when the server cannot be reached. */
    private val savedTaskData: () -> String? = { null },
) {
    /** Scans a product/cell/task code within an active task and verifies it against task fields. */
    suspend fun scanForTask(
        task: WorkerTask,
        rawCode: String,
        format: ScanCodeFormat = ScanCodeFormat.UNKNOWN,
    ): TaskScanOutcome {
        val parsed = parseScanCode(rawCode, format)

        if (parsed.expectedKind == ScanTargetKind.TASK && !parsed.taskId.isNullOrBlank()) {
            val isSameTask = parsed.taskId == task.id
            return TaskScanOutcome(
                status = if (isSameTask) TaskScanStatus.MATCHED else TaskScanStatus.MISMATCH,
                headline = if (isSameTask) "Это задание подтверждено" else "Это код другого задания",
                details = if (isSameTask) task.title else "Откройте то задание в списке или отсканируйте товар",
                parsedCode = parsed,
                serverResult = null,
                matchedStepIds = if (isSameTask) listOf("prepare") else emptyList(),
                auditNote = if (isSameTask) "Подтверждён код задания" else null,
            )
        }

        val warehouseId = task.warehouseId.trim()
        if (warehouseId.isEmpty()) {
            throw ApiException("В задании не указан склад. Сообщите руководителю")
        }

        val serverResult = try {
            sessionManager.withValidSession { baseUrl, token ->
                api.scanInventory(baseUrl, token, parsed.lookupCode, warehouseId)
            }
        } catch (err: IOException) {
            return scanOffline(task, parsed, warehouseId) ?: throw err
        } catch (err: ApiException) {
            if ((err.statusCode ?: 0) < 500) throw err
            return scanOffline(task, parsed, warehouseId) ?: throw err
        }
        return verifyScanForTask(task, parsed, serverResult)
    }

    /** Null when nothing is saved on the device yet. */
    private fun scanOffline(task: WorkerTask, parsed: ParsedScanCode, warehouseId: String): TaskScanOutcome? {
        val data = savedTaskData()?.let(::parseTaskData) ?: return null
        val found = data.find(parsed.lookupCode, warehouseId)
            ?: return TaskScanOutcome(
                // A cut list cannot prove that a code is wrong.
                status = if (data.truncated) TaskScanStatus.INFO else TaskScanStatus.MISMATCH,
                headline = if (data.truncated) "Без связи код проверить нельзя" else "Кода нет в ваших заданиях",
                details = if (data.truncated) {
                    "Сохранённый список неполный. Отсканируйте ещё раз, когда появится связь"
                } else {
                    "${parsed.lookupCode}: проверено по данным на устройстве, без связи с сервером"
                },
                parsedCode = parsed,
                serverResult = null,
                matchedStepIds = emptyList(),
                auditNote = null,
            )
        return verifyScanForTask(task, parsed, found)
    }

    /** Standalone scan lookup from the scanner screen. */
    suspend fun quickScan(
        warehouseId: String,
        rawCode: String,
        format: ScanCodeFormat = ScanCodeFormat.UNKNOWN,
    ): QuickScanOutcome {
        val parsed = parseScanCode(rawCode, format)

        if (parsed.expectedKind == ScanTargetKind.TASK && !parsed.taskId.isNullOrBlank()) {
            val task = sessionManager.withValidSession { baseUrl, token ->
                api.getTask(baseUrl, token, parsed.taskId)
            }
            return QuickScanOutcome(
                parsedCode = parsed,
                serverResult = null,
                resolvedTask = task,
            )
        }

        val cleanWarehouse = warehouseId.trim()
        if (cleanWarehouse.isEmpty()) {
            throw ApiException("Склад ещё не известен. Сначала обновите список заданий")
        }

        val serverResult = sessionManager.withValidSession { baseUrl, token ->
            api.scanInventory(baseUrl, token, parsed.lookupCode, cleanWarehouse)
        }
        return QuickScanOutcome(
            parsedCode = parsed,
            serverResult = serverResult,
            resolvedTask = null,
        )
    }
}

private fun formatScanQty(value: Double): String {
    return if (value % 1.0 == 0.0) value.toInt().toString() else value.toString()
}
