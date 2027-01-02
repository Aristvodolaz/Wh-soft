package com.wmsplatform.offline

import com.wmsplatform.api.SyncPullPage
import com.wmsplatform.api.WmsApi
import com.wmsplatform.api.parseSyncPull
import com.wmsplatform.data.AuthSession
import com.wmsplatform.data.CompletionEvidence
import com.wmsplatform.data.OfflineTaskController
import com.wmsplatform.data.ScanController
import com.wmsplatform.data.SessionManager
import com.wmsplatform.data.SessionStorage
import com.wmsplatform.data.TaskScanOutcome
import com.wmsplatform.data.TaskScanStatus
import com.wmsplatform.data.TaskWorkflowController
import com.wmsplatform.data.isoExpiryDate
import com.wmsplatform.data.parseTaskData
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.lang.reflect.Proxy

private fun taskDataJson(truncated: Boolean = false) = """{"truncated":$truncated,
  "products":[{"id":"p","sku":"SKU-1","name":"Товар","barcode":"4600000000008"}],
  "cells":[{"id":"c1","warehouseId":"wh","code":"A-1","barcode":"CELL-A1","zoneType":"STORAGE"}],
  "stock":[{"inventoryItemId":"i1","warehouseId":"wh","productId":"p","cellId":"c1","cellCode":"A-1",
    "lotNumber":null,"serialNumber":null,"expiryDate":null,"quantity":7,"reservedQuantity":2}]}"""

private val unused = Proxy.newProxyInstance(WmsApi::class.java.classLoader, arrayOf(WmsApi::class.java)) { _, _, _ ->
    error("not used")
} as WmsApi

/** The scan fails as without a network; nothing else may be called. */
private val noNetwork = object : WmsApi by unused {
    override fun scanInventory(baseUrl: String, accessToken: String, barcode: String, warehouseId: String) =
        throw IOException("offline")
}

private val sessions = object : SessionStorage {
    val session = AuthSession("https://wms.test", "demo", "a@wms.test", "a", "r", "WORKER", 0L)
    override fun baseUrl() = session.baseUrl
    override fun lastTenantSlug() = session.tenantSlug
    override fun lastEmail() = session.email
    override fun loadSession() = session
    override fun saveSession(session: AuthSession) = Unit
    override fun clearSession() = Unit
}

class OfflineScanTest {
    private val store = InMemoryLocalStore()
    private val server = FakeSyncServer()
    private val manager = SessionManager(noNetwork, sessions)

    private fun engine() = SyncEngine(store, server, NoAuth)
    private fun controller() =
        OfflineTaskController(store, engine(), TaskWorkflowController(noNetwork, manager))

    private fun work(id: String, type: String, metadata: Map<String, String> = emptyMap()) =
        task(id, status = "IN_PROGRESS", type = type).copy(warehouseId = "wh", productId = "p", metadata = metadata)

    private suspend fun scan(task: com.wmsplatform.api.WorkerTask, code: String): TaskScanOutcome =
        ScanController(noNetwork, manager, store::taskData).scanForTask(task, code)

    private fun sentPayload(): JsonObject = Json.parseToJsonElement(store.allOps().last().payloadJson).jsonObject
    private fun JsonObject.text(key: String) = this[key]?.jsonPrimitive?.content

    private fun pull(page: SyncPullPage) = runBlocking {
        server.pullQueue.addLast(page)
        engine().pullTasks()
    }

    @Test
    fun savedCopyIsNamedByItsHashAndKeptWhileTheServerSendsNone() {
        val copy = "{\"hash\":\"" + "a".repeat(32) + "\"," + taskDataJson().trimStart().drop(1)
        pull(SyncPullPage(emptyList(), "c", null, copy))
        pull(SyncPullPage(emptyList(), "c", null, null))
        assertEquals(listOf(null, "a".repeat(32)), server.pullHashes)
        assertEquals(copy, store.taskData())
    }

    @Test
    fun pullAnswerIsReadAndTheLastPageReplacesTheSavedCopy() {
        val page = parseSyncPull("""{"data":{"tasks":[],"cursor":"c","nextCursor":null,"taskData":${taskDataJson()}}}""")
        val data = parseTaskData(page.taskData!!)!!
        assertEquals(1, data.products.size)
        assertEquals(5.0, data.stock.single().item.availableQuantity, 0.0)
        assertNull(parseSyncPull("""{"data":{"tasks":[],"cursor":"c","nextCursor":"x|y","taskData":null}}""").taskData)

        pull(page)
        val empty = """{"truncated":false,"products":[],"cells":[],"stock":[]}"""
        server.pullQueue.addLast(SyncPullPage(emptyList(), "c", "2026-12-25T00:00:00Z|t1"))
        server.pullQueue.addLast(SyncPullPage(emptyList(), "c", null, empty))
        runBlocking { engine().pullTasks() }
        assertEquals(empty, store.taskData())
    }

    @Test
    fun articleSavedWithSpacesIsFoundUnlessTwoProductsShareIt() {
        fun find(vararg skus: String): String? {
            val products = skus.mapIndexed { i, sku -> """{"id":"p$i","sku":"$sku","name":"Товар","barcode":null}""" }
            val data = parseTaskData("""{"truncated":false,"products":$products,"cells":[],"stock":[]}""")!!
            return data.find("OLD-1", "wh")?.product?.id
        }
        assertEquals("p0", find("  OLD-1 "))
        assertEquals("p1", find(" OLD-1", "OLD-1"))
        assertNull(find(" OLD-1", "OLD-1 "))
    }

    @Test
    fun savedDataBelongsToTheAccountAndGoesWithIt() {
        OfflineOwnership.claim(store, "a")
        store.setTaskData(taskDataJson())
        OfflineOwnership.claim(store, "b")
        assertNull(store.taskData())
    }

    @Test
    fun putAwayIsScannedAndCompletedWithoutNetworkAfterARestart() = runBlocking {
        pull(SyncPullPage(emptyList(), "c", null, taskDataJson()))
        val task = work("t1", "PUT_AWAY", mapOf("inventoryItemId" to "i1"))
        store.upsertTask(task)
        server.pushScript.addLast(IOException("offline"))

        // New objects over the same store: the app was restarted without a network.
        val cell = scan(task, "CELL-A1")
        assertEquals(TaskScanStatus.MATCHED, cell.status)
        val evidence = CompletionEvidence().withScan(cell.serverResult, task, cell.parsedCode).copy(quantity = 3)
        controller().completeTask("t1", evidence = evidence)

        assertEquals("c1", sentPayload().text("cellId"))
        assertNull("the server takes the task's row", sentPayload().text("inventoryItemId"))
        assertEquals("3", sentPayload().text("quantity"))
    }

    @Test
    fun gtin14MatchesTheSavedEan13AndCountTakesTheStockQuantity() = runBlocking {
        store.setTaskData(taskDataJson())
        val task = work("t", "COUNT")
        val outcome = scan(task, "(01)04600000000008")
        assertEquals(TaskScanStatus.MATCHED, outcome.status)
        val evidence = CompletionEvidence().withScan(outcome.serverResult, task, outcome.parsedCode)
        assertEquals("i1", evidence.inventoryItemId)
        assertEquals(7, evidence.expectedQuantity)
    }

    @Test
    fun unknownCodeIsAMismatchOnlyWhenTheListIsComplete() = runBlocking {
        store.setTaskData(taskDataJson())
        assertEquals(TaskScanStatus.MISMATCH, scan(work("t", "PICK"), "999").status)
        store.setTaskData(taskDataJson(truncated = true))
        val cut = scan(work("t", "PICK"), "999")
        assertEquals(TaskScanStatus.INFO, cut.status)
        assertNull(cut.serverResult)
    }

    @Test(expected = IOException::class)
    fun withoutSavedDataTheNetworkErrorIsReported() {
        runBlocking { scan(work("t", "PICK"), "999") }
    }

    @Test
    fun receiptSendsLotSerialAndExpiryAndOneUnit() = runBlocking {
        store.setTaskData(taskDataJson())
        val task = work("t1", "RECEIVE")
        store.upsertTask(task)
        server.pushScript.addLast(IOException("offline"))
        val goods = scan(task, "010460000000000817270200" + "10LOT7\u001D21SN1")
        val cell = scan(task, "CELL-A1")
        val evidence = CompletionEvidence()
            .withScan(goods.serverResult, task, goods.parsedCode)
            .withScan(cell.serverResult, task, cell.parsedCode)
        assertTrue(goods.details.contains("1 шт"))

        controller().completeTask("t1", evidence = evidence.copy(quantity = 5))

        val sent = sentPayload()
        assertEquals("LOT7", sent.text("lotNumber"))
        assertEquals("SN1", sent.text("serialNumber"))
        assertEquals("2027-02-28", sent.text("expiryDate"))
        assertEquals("1", sent.text("quantity"))
    }

    @Test
    fun otherTypesNeverSendReceiptFieldsAndPickSendsTheRealQuantity() = runBlocking {
        val task = work("t1", "PICK")
        store.upsertTask(task)
        server.pushScript.addLast(IOException("offline"))
        controller().completeTask("t1", evidence = CompletionEvidence(quantity = 2, lotNumber = "L", serialNumber = "S"))
        assertEquals("2", sentPayload().text("quantity"))
        assertNull(sentPayload().text("lotNumber"))
        assertNull(sentPayload().text("serialNumber"))
    }

    @Test
    fun expiryDateIsIsoOrNothing() {
        assertEquals("2025-12-31", isoExpiryDate("251231"))
        assertEquals("2026-01-05", isoExpiryDate("2026-01-05"))
        assertNull(isoExpiryDate("251332"))
        assertNull(isoExpiryDate("soon"))
    }
}
