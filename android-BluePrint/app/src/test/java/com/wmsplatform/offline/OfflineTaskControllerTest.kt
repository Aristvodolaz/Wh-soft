package com.wmsplatform.offline

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.SyncApi
import com.wmsplatform.api.SyncOperationPayload
import com.wmsplatform.api.SyncOpResult
import com.wmsplatform.api.ScannedStockItem
import com.wmsplatform.api.ServerScanResult
import com.wmsplatform.api.SyncPullPage
import com.wmsplatform.api.WmsApi
import com.wmsplatform.data.CompletionEvidence
import com.wmsplatform.data.OfflineTaskController
import com.wmsplatform.data.syncNoticeText
import com.wmsplatform.data.SessionExpiredException
import com.wmsplatform.data.SessionManager
import com.wmsplatform.data.SessionStorage
import com.wmsplatform.data.TaskWorkflowController
import com.wmsplatform.data.AuthSession
import com.wmsplatform.api.TokenPayload
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException

class OfflineTaskControllerTest {
    private val store = InMemoryLocalStore()
    private val server = FakeSyncServer()
    private var now = 2_000_000L

    private fun controller(sync: SyncApi = server, auth: AuthorizedCall = NoAuth): OfflineTaskController {
        val engine = SyncEngine(store, sync, auth, clockMs = { now }, random = { 0L })
        val online = TaskWorkflowController(Unsupported, SessionManager(Unsupported, EmptySessionStorage))
        return OfflineTaskController(store, engine, online, clockMs = { now })
    }

    @Test
    fun startWhileOfflineIsAppliedLocallyAndQueuedWithoutError() = runBlocking {
        store.upsertTask(task("t1", status = "ASSIGNED"))
        server.pushScript.addLast(IOException("no network"))

        val result = controller().startTask("t1")

        assertEquals("IN_PROGRESS", result.status)
        assertEquals("IN_PROGRESS", store.tasks().single().status)
        val queued = store.allOps().single()
        assertEquals("TASK_START", queued.type)
        assertEquals("t1", queued.taskId)
        assertEquals(OpStatus.PENDING, queued.status)
        assertEquals(1, controller().counts().pending)
        assertEquals(emptyList<String>(), server.applied)
    }

    @Test
    fun completeWhenOnlineIsSentAndCacheMatchesServer() = runBlocking {
        store.upsertTask(task("t1", status = "IN_PROGRESS", type = "PACK"))

        val result = controller().completeTask("t1", notes = "  сверено  ")

        assertEquals("COMPLETED", result.status)
        assertEquals("сверено", result.notes)
        assertEquals(1, server.applied.size)
        assertEquals(0, store.counts().pending)
        assertEquals(0, store.allOps().size)
    }

    @Test
    fun operationRefusedByServerShowsServerMessageAndRestoresServerState() = runBlocking {
        store.upsertTask(task("t1", status = "ASSIGNED"))
        server.refuseTypes += "TASK_START"
        server.serverTasks = listOf(task("t1", status = "ASSIGNED"))

        try {
            controller().startTask("t1")
            fail("expected ApiException")
        } catch (err: ApiException) {
            assertEquals("Задание уже не назначено вам", err.message)
        }

        assertEquals(1, store.counts().rejected)
        // The refused op is no longer open, so the pull brings the server's real status back.
        assertEquals("ASSIGNED", store.tasks().single().status)
    }

    @Test
    fun invalidStateIsRefusedBeforeAnythingIsQueued() = runBlocking {
        store.upsertTask(task("t1", status = "COMPLETED"))

        try {
            controller().startTask("t1")
            fail("expected ApiException")
        } catch (err: ApiException) {
            assertEquals("Нельзя начать это задание: его состояние изменилось. Обновите список заданий", err.message)
        }
        assertEquals(0, store.allOps().size)
    }

    @Test
    fun failWithoutReasonIsRefused() = runBlocking {
        store.upsertTask(task("t1", status = "IN_PROGRESS"))

        try {
            controller().failTask("t1", "   ")
            fail("expected ApiException")
        } catch (err: ApiException) {
            assertEquals("Укажите причину ошибки задания", err.message)
        }
        assertEquals(0, store.allOps().size)
    }

    @Test
    fun expiredSessionAfterActionKeepsItQueuedForLaterSend() = runBlocking {
        store.upsertTask(task("t1", status = "ASSIGNED"))

        try {
            controller(auth = ExpiredAuth).startTask("t1")
            fail("expected SessionExpiredException")
        } catch (_: SessionExpiredException) {
            // expected: the worker must sign in again
        }
        assertEquals(OpStatus.PENDING, store.allOps().single().status)
    }

    @Test
    fun listingWhileOfflineShowsCachedTasksAndKeepsLocalChanges() = runBlocking {
        store.upsertTask(task("t1", status = "ASSIGNED"))
        store.upsertTask(task("t2", status = "ASSIGNED", title = "Отбор SO-7"))
        server.pushScript.addLast(IOException("offline"))
        controller().startTask("t1")

        val page = controller(sync = offlineApi()).loadMyTasks()

        assertEquals(listOf("t1", "t2"), page.items.map { it.id })
        assertEquals("IN_PROGRESS", page.items.first { it.id == "t1" }.status)
        assertEquals(null, page.nextCursor)
    }

    @Test
    fun searchFiltersCachedTasksByTitle() = runBlocking {
        store.upsertTask(task("t1", title = "Приёмка PO-101"))
        store.upsertTask(task("t2", title = "Отбор SO-7"))
        val page = controller(sync = offlineApi()).loadMyTasks(search = " отбор ")

        assertEquals(listOf("t2"), page.items.map { it.id })
    }

    @Test
    fun opIdIsFixedAtEnqueueAndSentUnchangedOnRetry() = runBlocking {
        store.upsertTask(task("t1", status = "ASSIGNED"))
        server.pushScript.addLast(IOException("offline"))
        controller().startTask("t1")
        val opId = store.allOps().single().opId

        now += 10 * 60_000L
        controller().loadMyTasks()

        assertTrue(server.batches.all { it == listOf(opId) })
        assertEquals(0, store.counts().pending)
    }

    /** Every call fails as a dropped connection would. */
    private fun offlineApi(): SyncApi = object : SyncApi {
        override fun push(baseUrl: String, accessToken: String, deviceId: String, operations: List<SyncOperationPayload>): List<SyncOpResult> =
            throw IOException("offline")

        override fun pull(baseUrl: String, accessToken: String, since: String?, until: String?, nextCursor: String?, taskDataHash: String?): SyncPullPage =
            throw IOException("offline")
    }

    private object Unsupported : WmsApi {
        override fun login(baseUrl: String, email: String, password: String, tenantSlug: String): TokenPayload = unsupported()
        override fun loginWithPin(baseUrl: String, email: String, pin: String, tenantSlug: String): TokenPayload = unsupported()
        override fun refresh(baseUrl: String, refreshToken: String): TokenPayload = unsupported()
        override fun logout(baseUrl: String, accessToken: String) = unsupported()
        override fun myTasks(baseUrl: String, accessToken: String, cursor: String?, limit: Int?, search: String?) = unsupported()
        override fun getTask(baseUrl: String, accessToken: String, taskId: String) = unsupported()
        override fun claimTask(baseUrl: String, accessToken: String, taskId: String) = unsupported()
        override fun autoAssign(baseUrl: String, accessToken: String, warehouseId: String, type: String?): com.wmsplatform.api.WorkerTask =
            throw UnsupportedOperationException()

        override fun startTask(baseUrl: String, accessToken: String, taskId: String) = unsupported()
        override fun completeTask(baseUrl: String, accessToken: String, taskId: String, notes: String?) = unsupported()
        override fun failTask(baseUrl: String, accessToken: String, taskId: String, reason: String) = unsupported()
        override fun scanInventory(baseUrl: String, accessToken: String, barcode: String, warehouseId: String) = unsupported()
        private fun unsupported(): Nothing = throw IllegalStateException("online call not expected in this test")
    }

    private object EmptySessionStorage : SessionStorage {
        override fun baseUrl(): String = ""
        override fun lastTenantSlug(): String = ""
        override fun lastEmail(): String = ""
        override fun loadSession(): AuthSession? = null
        override fun saveSession(session: AuthSession) = Unit
        override fun clearSession() = Unit
    }

    @Test
    fun syncNoticeNamesRefusalsFirstThenPendingAndIsEmptyWhenSent() {
        assertEquals(null, syncNoticeText(OutboxCounts(pending = 0, rejected = 0)))
        assertTrue(syncNoticeText(OutboxCounts(pending = 2, rejected = 0))!!.contains("Не отправлено действий: 2"))
        assertTrue(syncNoticeText(OutboxCounts(pending = 2, rejected = 1))!!.contains("Сервер отклонил действий: 1"))
    }

    @Test
    fun receiveCompletionWithoutScannedCellIsRefusedBeforeQueueing() = runBlocking {
        store.upsertTask(task("t1", status = "IN_PROGRESS", type = "RECEIVE").copy(productId = "p-1"))

        try {
            controller().completeTask("t1", evidence = CompletionEvidence(quantity = 5))
            fail("expected ApiException")
        } catch (err: ApiException) {
            assertEquals("Отсканируйте ячейку приёмки", err.message)
        }
        assertEquals(0, store.allOps().size)
    }

    @Test
    fun countCompletionQueuesScannedItemAndCountedQuantity() = runBlocking {
        store.upsertTask(task("t1", status = "IN_PROGRESS", type = "COUNT"))
        server.pushScript.addLast(IOException("offline"))
        val item = "11111111-1111-4111-8111-111111111111"

        controller().completeTask("t1", evidence = CompletionEvidence(inventoryItemId = item, quantity = 7, expectedQuantity = 10))

        val payload = kotlinx.serialization.json.Json.parseToJsonElement(store.allOps().single().payloadJson).jsonObject
        assertEquals(item, payload.getValue("inventoryItemId").jsonPrimitive.content)
        assertEquals(7, payload.getValue("quantity").jsonPrimitive.content.toInt())
        assertEquals(10, payload.getValue("expectedQuantity").jsonPrimitive.content.toInt())
        assertEquals(false, payload.containsKey("cellId"))
        assertEquals(1, store.counts().pending)
    }

    @Test
    fun scanFillsCellFromCellMatchAndItemFromSingleStockLine() {
        val cell = CompletionEvidence().withScan(
            ServerScanResult("CELL", null, "A-01-02", "A", emptyList(), cellId = "c-1"),
        )
        assertEquals("c-1", cell.cellId)
        assertEquals(null, cell.inventoryItemId)

        val product = cell.withScan(
            ServerScanResult("PRODUCT", null, null, null, listOf(stockLine("item-9"))),
        )
        assertEquals("item-9", product.inventoryItemId)
        assertEquals("c-1", product.cellId)
    }

    @Test
    fun ambiguousProductScanDoesNotGuessTheItem() {
        val evidence = CompletionEvidence().withScan(
            ServerScanResult("PRODUCT", null, null, null, listOf(stockLine("a"), stockLine("b"))),
        )
        assertEquals(null, evidence.inventoryItemId)
    }

    private class FreeTasks(private val answer: () -> com.wmsplatform.api.WorkerTask) : WmsApi by Unsupported {
        var askedWarehouse: String? = null
        override fun myWarehouses(baseUrl: String, accessToken: String) = listOf("wh-1")
        override fun autoAssign(baseUrl: String, accessToken: String, warehouseId: String, type: String?) =
            answer().also { askedWarehouse = warehouseId }
    }

    private fun taking(api: WmsApi): OfflineTaskController {
        val session = object : SessionStorage by EmptySessionStorage {
            override fun loadSession() = AuthSession("https://wms.test", "t", "w@wms.test", "a", "r", "WORKER", Long.MAX_VALUE)
        }
        return OfflineTaskController(store, SyncEngine(store, server, NoAuth), TaskWorkflowController(api, SessionManager(api, session)))
    }

    @Test
    fun refreshWithoutNetworkSaysThatTheDamagedSchemeStays() = runBlocking {
        val offline = object : WmsApi by FreeTasks({ task("x") }) {
            override fun getTask(baseUrl: String, accessToken: String, taskId: String) = throw IOException("offline")
        }
        store.upsertTask(task("plain"))
        store.upsertTask(task("load", type = "LOAD").copy(metadata = mapOf("loadingPlan" to "[]")))

        assertEquals("plain", taking(offline).refreshTask("plain").id)
        val failure = runCatching { taking(offline).refreshTask("load") }.exceptionOrNull()
        assertEquals("Нет связи с сервером, схема погрузки не обновлена. Повторите, когда связь появится", failure?.message)
    }

    @Test
    fun nextFreeTaskIsTakenAndSavedEvenWithAnEmptyList() = runBlocking {
        val api = FreeTasks { task("free", status = "ASSIGNED") }

        assertEquals("free", taking(api).takeNextTask().id)

        assertEquals("wh-1", api.askedWarehouse)
        assertEquals("free", store.tasks().single().id)
    }

    @Test
    fun nextTaskIsTakenWhereTheLastOneWasAfterTheListIsEmpty() = runBlocking {
        val api = FreeTasks { task("free") }
        store.upsertTask(task("done", status = "COMPLETED").copy(warehouseId = "wh-2"))
        store.setCursor("2026-12-30T09:00:00Z")
        taking(api).loadMyTasks()
        assertEquals(emptyList<Any>(), store.tasks())

        taking(api).takeNextTask()

        assertEquals("wh-2", api.askedWarehouse)
    }

    @Test
    fun noFreeTaskAndNoNetworkAreExplainedToTheWorker() = runBlocking {
        val none = runCatching { taking(FreeTasks { throw ApiException("x", 404) }).takeNextTask() }.exceptionOrNull()
        assertEquals("Свободных заданий сейчас нет", none?.message)
        val offline = runCatching { taking(FreeTasks { throw IOException("x") }).takeNextTask() }.exceptionOrNull()
        assertEquals("Взять новое задание можно только при связи с сервером", offline?.message)
    }

    @Test
    fun finishedTasksLeaveTheListButOnesWithUnsentWorkStay() = runBlocking {
        store.setCursor("2026-12-30T09:00:00Z")
        store.upsertTask(task("low").copy(priority = "LOW"))
        store.upsertTask(task("urgent").copy(priority = "URGENT"))
        store.upsertTask(task("done", status = "COMPLETED"))
        store.upsertTask(task("unsent", status = "COMPLETED"))
        store.enqueue(NewOp("TASK_COMPLETE", "unsent", "{}", "2026-12-30T10:00:00Z"), 0L)
        store.upsertTask(task("started", status = "IN_PROGRESS").copy(priority = "LOW"))
        repeat(2) { server.pushScript.addLast(IOException("offline")) }

        val ids = controller().loadMyTasks().items.map { it.id }

        assertEquals(listOf("started", "urgent", "unsent", "low"), ids)
    }

    private fun stockLine(id: String) = ScannedStockItem(
        id = id, productId = "p", productSku = null, productName = null, cellId = null, cellCode = null,
        quantity = 1.0, reservedQuantity = 0.0, availableQuantity = 1.0, lotNumber = null,
        serialNumber = null, expiryDate = null,
    )

    @Test
    fun refusedCompletionLeavesTheTaskInProgressOnTheTerminal() = runBlocking {
        // The server row never changed, so a delta pull would not restore it: the cache must.
        store.upsertTask(task("t1", status = "IN_PROGRESS", type = "PACK"))
        server.refuseTypes += "TASK_COMPLETE"
        server.serverTasks = listOf(task("t1", status = "IN_PROGRESS", type = "PACK"))

        try {
            controller().completeTask("t1")
            fail("expected ApiException")
        } catch (_: ApiException) {
        }

        assertEquals("IN_PROGRESS", store.tasks().single().status)
    }

    @Test
    fun cellScanKeepsTheItemAndProductScanWithSeveralLinesClearsIt() {
        val itemScan = CompletionEvidence(inventoryItemId = "item-1")
        val cellScan = itemScan.withScan(
            ServerScanResult("CELL", null, "A-01", "A", emptyList(), cellId = "cell-9"),
        )
        assertEquals("item-1", cellScan.inventoryItemId)
        assertEquals("cell-9", cellScan.cellId)

        val ambiguous = cellScan.withScan(
            ServerScanResult("PRODUCT", null, null, null, listOf(stockLine("a"), stockLine("b"))),
        )
        assertEquals(null, ambiguous.inventoryItemId)
        assertEquals("cell-9", ambiguous.cellId)
    }

    @Test
    fun receiptWithoutTaskProductNeedsScannedProduct() = runBlocking {
        store.upsertTask(task("t1", status = "IN_PROGRESS", type = "RECEIVE").copy(productId = null))

        try {
            controller().completeTask("t1", evidence = CompletionEvidence(cellId = "c-1", quantity = 2))
            fail("expected ApiException")
        } catch (err: ApiException) {
            assertEquals("Отсканируйте товар приёмки", err.message)
        }
        assertEquals(0, store.allOps().size)
    }

    @Test
    fun countWithoutTheSeenStockIsRefusedBeforeQueueing() = runBlocking {
        store.upsertTask(task("t1", status = "IN_PROGRESS", type = "COUNT"))

        try {
            controller().completeTask("t1", evidence = CompletionEvidence(inventoryItemId = "i-1", quantity = 7))
            fail("expected ApiException")
        } catch (err: ApiException) {
            assertEquals("Отсканируйте товар перед пересчётом", err.message)
        }
        assertEquals(0, store.allOps().size)
    }
}
