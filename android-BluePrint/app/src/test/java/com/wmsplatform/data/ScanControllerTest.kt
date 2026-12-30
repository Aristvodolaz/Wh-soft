package com.wmsplatform.data

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.DEFAULT_API_BASE_URL
import com.wmsplatform.api.ScannedProduct
import com.wmsplatform.api.ScannedStockItem
import com.wmsplatform.api.ServerScanResult
import com.wmsplatform.api.TaskPage
import com.wmsplatform.api.TokenPayload
import com.wmsplatform.api.WmsApi
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.scanner.ScanCodeFormat
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class ScanMemoryStorage : SessionStorage {
    var session: AuthSession? = AuthSession(
        baseUrl = DEFAULT_API_BASE_URL,
        tenantSlug = "blueprint-log",
        email = "stepan.worker@blueprint.com",
        accessToken = "acc-1",
        refreshToken = "ref-1",
        role = "WORKER",
        expiresAtEpochMs = 10_000_000L,
    )

    override fun baseUrl(): String = session?.baseUrl ?: DEFAULT_API_BASE_URL
    override fun lastTenantSlug(): String = "blueprint-log"
    override fun lastEmail(): String = "stepan.worker@blueprint.com"
    override fun loadSession(): AuthSession? = session
    override fun saveSession(session: AuthSession) {
        this.session = session
    }

    override fun clearSession() {
        session = null
    }
}

private class ScanFakeApi : WmsApi {
    var requireFreshToken = false
    var scanHandler: (String, String) -> ServerScanResult = { _, _ ->
        ServerScanResult("PRODUCT", null, null, null, emptyList())
    }
    var taskHandler: (String) -> WorkerTask = { id ->
        WorkerTask(id, "Отбор по QR", "PICK", "ASSIGNED", "HIGH", null, 5.0, warehouseId = "wh-1")
    }

    override fun login(baseUrl: String, email: String, password: String, tenantSlug: String): TokenPayload =
        TokenPayload("acc-1", "ref-1", "WORKER", 3600)

    override fun loginWithPin(baseUrl: String, email: String, pin: String, tenantSlug: String): TokenPayload =
        TokenPayload("acc-1", "ref-1", "WORKER", 3600)

    override fun refresh(baseUrl: String, refreshToken: String): TokenPayload =
        TokenPayload("acc-2", "ref-2", "WORKER", 3600)

    override fun logout(baseUrl: String, accessToken: String) = Unit

    override fun myTasks(
        baseUrl: String,
        accessToken: String,
        cursor: String?,
        limit: Int?,
        search: String?,
    ): TaskPage = TaskPage(emptyList(), null)

    override fun getTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask =
        taskHandler(taskId)

    override fun claimTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask = taskHandler(taskId)
    override fun autoAssign(baseUrl: String, accessToken: String, warehouseId: String, type: String?): WorkerTask =
        throw UnsupportedOperationException()

    override fun startTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask = taskHandler(taskId)
    override fun completeTask(baseUrl: String, accessToken: String, taskId: String, notes: String?): WorkerTask =
        taskHandler(taskId)

    override fun failTask(baseUrl: String, accessToken: String, taskId: String, reason: String): WorkerTask =
        taskHandler(taskId)

    override fun scanInventory(
        baseUrl: String,
        accessToken: String,
        barcode: String,
        warehouseId: String,
    ): ServerScanResult {
        if (requireFreshToken && accessToken == "acc-1") {
            throw ApiException("Expired", statusCode = 401)
        }
        return scanHandler(barcode, warehouseId)
    }
}

class ScanControllerTest {
    @Test
    fun putAwayWithoutDestinationAcceptsAnyCellAndWithOneOnlyThatCell() {
        val dockTask = WorkerTask(
            id = "t", title = "Размещение", type = "PUT_AWAY", status = "IN_PROGRESS", priority = "NORMAL",
            description = null, quantity = 5.0, fromCellId = "dock", metadata = mapOf("fromCellCode" to "DOCK"),
        )
        val shelf = ServerScanResult("CELL", null, "A-1", null, emptyList(), cellId = "shelf")
        val code = com.wmsplatform.scanner.parseScanCode("A-1")

        assertEquals(TaskScanStatus.MATCHED, verifyScanForTask(dockTask, code, shelf).status)
        assertEquals(TaskScanStatus.MISMATCH, verifyScanForTask(dockTask.copy(toCellId = "other"), code, shelf).status)
    }

    @Test
    fun matchingProductQrMarksChecklistStepsAndBuildsAuditNote() = runBlocking {
        val storage = ScanMemoryStorage()
        val api = ScanFakeApi().apply {
            requireFreshToken = true
            scanHandler = { barcode, wh ->
                assertEquals("5901234123457", barcode)
                assertEquals("wh-1", wh)
                ServerScanResult(
                    matchType = "PRODUCT",
                    product = ScannedProduct("prod-1", "SKU-1", "Болт М8", "5901234123457", "PIECE"),
                    cellCode = null,
                    zoneCode = null,
                    inventoryItems = listOf(
                        ScannedStockItem("item-1", "prod-1", "SKU-1", "Болт М8", "cell-1", "A-01", 20.0, 5.0, 15.0, "LOT-9", null, null),
                    ),
                )
            }
        }
        val controller = ScanController(api, SessionManager(api, storage, clockMs = { 1_000L }))
        val task = WorkerTask(
            id = "task-1",
            title = "Отбор Болт М8",
            type = "PICK",
            status = "IN_PROGRESS",
            priority = "URGENT",
            description = null,
            quantity = 5.0,
            warehouseId = "wh-1",
            fromCellId = "cell-1",
            productId = "prod-1",
        )

        val outcome = controller.scanForTask(
            task,
            """{"barcode":"5901234123457","lotNumber":"LOT-9"}""",
            ScanCodeFormat.QR_CODE,
        )

        assertEquals(TaskScanStatus.MATCHED, outcome.status)
        assertTrue(outcome.matchedStepIds.contains("verify_sku"))
        assertTrue(outcome.auditNote?.contains("LOT-9") == true)
        assertEquals("acc-2", storage.loadSession()?.accessToken)
    }

    @Test
    fun mismatchedProductReturnsMismatchWithoutCheckingSteps() = runBlocking {
        val storage = ScanMemoryStorage()
        val api = ScanFakeApi().apply {
            scanHandler = { _, _ ->
                ServerScanResult(
                    matchType = "PRODUCT",
                    product = ScannedProduct("prod-OTHER", "SKU-999", "Другой товар", "111", "PIECE"),
                    cellCode = null,
                    zoneCode = null,
                    inventoryItems = emptyList(),
                )
            }
        }
        val controller = ScanController(api, SessionManager(api, storage, clockMs = { 1_000L }))
        val task = WorkerTask(
            id = "task-1",
            title = "Отбор",
            type = "PICK",
            status = "IN_PROGRESS",
            priority = "NORMAL",
            description = null,
            quantity = 1.0,
            warehouseId = "wh-1",
            productId = "prod-EXPECTED",
        )

        val outcome = controller.scanForTask(task, "111", ScanCodeFormat.BARCODE_1D)

        assertEquals(TaskScanStatus.MISMATCH, outcome.status)
        assertTrue(outcome.matchedStepIds.isEmpty())
        assertNull(outcome.auditNote)
    }

    @Test
    fun cellScanVerifiesCellIdAndZoneAndTaskQrWorksInQuickScan() = runBlocking {
        val storage = ScanMemoryStorage()
        val api = ScanFakeApi().apply {
            scanHandler = { barcode, _ ->
                assertEquals("A-01-01", barcode)
                ServerScanResult(
                    matchType = "CELL",
                    product = null,
                    cellCode = "A-01-01",
                    zoneCode = "GS-01",
                    inventoryItems = listOf(
                        ScannedStockItem("item-1", "prod-1", "SKU-1", "Товар", "cell-a1", "A-01-01", 10.0, 0.0, 10.0, null, null, null),
                    ),
                )
            }
        }
        val controller = ScanController(api, SessionManager(api, storage, clockMs = { 1_000L }))
        val task = WorkerTask(
            id = "task-1",
            title = "Размещение",
            type = "PUT_AWAY",
            status = "IN_PROGRESS",
            priority = "NORMAL",
            description = null,
            quantity = 10.0,
            warehouseId = "wh-1",
            toCellId = "cell-a1",
            metadata = mapOf("zone" to "GS-01"),
        )

        val cellOutcome = controller.scanForTask(task, "CELL:A-01-01")
        assertEquals(TaskScanStatus.MATCHED, cellOutcome.status)
        assertTrue(cellOutcome.matchedStepIds.contains("move_to_cell"))

        val taskQrOutcome = controller.scanForTask(task, "wms://task/other-task")
        assertEquals(TaskScanStatus.MISMATCH, taskQrOutcome.status)

        val quickTask = controller.quickScan("wh-1", "wms://task/task-77")
        assertNotNull(quickTask.resolvedTask)
        assertEquals("task-77", quickTask.resolvedTask?.id)
    }
}
