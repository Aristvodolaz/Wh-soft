package com.wmsplatform.offline

import com.wmsplatform.api.WmsClient
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.data.AuthSession
import com.wmsplatform.data.CompletionEvidence
import com.wmsplatform.data.OfflineTaskController
import com.wmsplatform.data.ScanController
import com.wmsplatform.data.SessionExpiredException
import com.wmsplatform.data.SessionManager
import com.wmsplatform.data.SessionStorage
import com.wmsplatform.data.TaskScanStatus
import com.wmsplatform.data.TaskWorkflowController
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import java.io.IOException

/** Where the shift runs: a test server with an administrator of its own organisation. Never a working one. */
class ShiftServer(val baseUrl: String, val tenantSlug: String, val adminEmail: String, val adminPassword: String)

/**
 * One worker's shift against a REAL server: 40 supply lines are taken online, received during nine hours
 * without a network with restarts in between, sent when the network returns, then the rest is received and
 * everything is put away, again offline. One put-away is cancelled and the PIN is changed in the office while the
 * terminal is offline. In the end the server's stock must equal what the terminal did.
 *
 * [openStore] opens the terminal's storage anew, as after a restart of the application.
 */
class ShiftScenario(private val server: ShiftServer, private val openStore: () -> LocalStore) {
    private val run = System.currentTimeMillis().toString(36).uppercase()
    private val sessions = MemorySessions()

    private var networkUp = true
    private var loseNextAnswer = false
    private var clock = System.currentTimeMillis()

    /** What the worker did: "barcode@cell" -> units. */
    private val expected = sortedMapOf<String, Int>()
    private var offlineMs = 0L
    private var restarts = 0

    private lateinit var store: LocalStore
    private lateinit var tasks: OfflineTaskController
    private lateinit var scans: ScanController

    suspend fun play(): String {
        val pin = "4826"
        val worker = "worker-$run@shift.test"
        val warehouseId = prepareWarehouse(worker, pin)

        restart()
        val session = SessionManager(api, sessions).loginWithPin(server.baseUrl, server.tenantSlug, worker, pin)
        OfflineOwnership.claim(store, ownerKey(session))

        val receipts = takeAll("RECEIVE")
        assertEquals(LINES, receipts.size)

        val short = ArrayList<String>()
        goOffline(9)
        receipts.forEachIndexed { i, task ->
            workFor(13)
            if (i % 7 == 6) restart()
            when {
                i % 10 == 9 -> {
                    tasks.startTask(task.id)
                    tasks.failTask(task.id, "Недостача количества")
                }
                i % 4 == 0 -> {
                    process(task, "DOCK-$run", 7)
                    short += task.metadata.getValue("barcode")
                }
                else -> process(task, "DOCK-$run", 10)
            }
        }
        val firstDrain = goOnline(expectQueued = LINES * 2)

        val rests = takeAll("RECEIVE")
        assertEquals("the undone part of every short line came back", short.sorted(), rests.map { it.metadata.getValue("barcode") }.sorted())
        rests.forEach { assertEquals(3.0, it.quantity!!, 0.0) }
        goOffline(1)
        rests.forEach { workFor(3); process(it, "DOCK-$run", 3) }
        val secondDrain = goOnline(expectQueued = rests.size * 2)

        val allPutAways = takeAll("PUT_AWAY")
        val cancelled = allPutAways.last()
        val putAways = allPutAways.dropLast(1)
        goOffline(8)
        putAways.forEachIndexed { i, task ->
            workFor(8)
            if (i % 9 == 8) restart()
            process(task, "S${i % 6 + 1}-$run", task.quantity!!.toInt())
        }
        val thirdDrain = goOnline(expectQueued = putAways.size * 2)

        cancelledAndPinChangedOffline(cancelled, session, worker, pin)

        val actual = stockOnServer(warehouseId, receipts.map { it.metadata.getValue("barcode") })
        assertEquals("stock on the server equals what the terminal did", expected.filterValues { it != 0 }, actual)
        assertTrue("drained within 30 s", maxOf(firstDrain, secondDrain, thirdDrain) < 30_000)

        return "Смена: ${receipts.size + rests.size + putAways.size} заданий, без связи ${offlineMs / 3_600_000.0} ч (часы ускорены), " +
            "перезапусков $restarts, единиц на складе ${actual.values.sum()}. " +
            "Очередь ушла: ${LINES * 2} действий за $firstDrain мс, ${rests.size * 2} за $secondDrain мс, " +
            "${putAways.size * 2} за $thirdDrain мс. Потерь и дублей нет. " +
            "Отменённое в панели задание отклонено, остаток прежний. Смена PIN закрыла прежний сеанс, очередь сохранена."
    }

    /** The worker finishes a task the office has cancelled meanwhile, and the session is closed by a new PIN. */
    private suspend fun cancelledAndPinChangedOffline(task: WorkerTask, session: AuthSession, worker: String, oldPin: String) {
        val newPin = "593071"
        val before = expected.toMap()
        goOffline(1)
        office("POST", "tasks/${task.id}/cancel", "{}")
        office("POST", "employees/$workerId/pin", """{"pin":"$newPin"}""")
        process(task, "S1-$run", task.quantity!!.toInt())
        expected.clear()
        expected += before

        restart()
        clock = System.currentTimeMillis()
        networkUp = true
        assertTrue("the old session is closed", runCatching { tasks.syncNow() }.exceptionOrNull() is SessionExpiredException)
        assertEquals("the queue waits for the new sign-in", OutboxCounts(2, 0), tasks.counts())

        val manager = SessionManager(api, sessions)
        val login = { pin: String -> runCatching { manager.loginWithPin(server.baseUrl, server.tenantSlug, worker, pin) } }
        assertTrue("the old PIN is refused", login(oldPin).isFailure)
        val renewed = login(newPin).getOrThrow()
        assertTrue(renewed.accessToken != session.accessToken)
        OfflineOwnership.claim(store, ownerKey(renewed))
        tasks.syncNow()
        assertEquals("the cancelled task is refused, not lost in silence", OutboxCounts(0, 2), tasks.counts())
        tasks.problems().forEach { op ->
            assertTrue("a refusal the worker can read: ${op.errorMessage}", op.errorMessage.orEmpty().any { it in 'а'..'я' })
            tasks.dismissRejected(op.opId)
        }
        assertEquals(OutboxCounts(0, 0), tasks.counts())
    }

    /** The application is killed and started again: only the storage and the session survive. */
    private fun restart() {
        restarts++
        store = openStore()
        val manager = SessionManager(api, sessions, clockMs = { clock })
        val engine = SyncEngine(store, api, SessionAuth(manager, sessions, store), clockMs = { clock })
        tasks = OfflineTaskController(store, engine, TaskWorkflowController(api, manager), clockMs = { clock })
        scans = ScanController(api, manager) { store.taskData() }
    }

    private suspend fun takeAll(type: String): List<WorkerTask> {
        val taken = ArrayList<WorkerTask>()
        while (true) {
            val failure = runCatching { taken += tasks.takeNextTask(type) }.exceptionOrNull() ?: continue
            assertEquals("Свободных заданий сейчас нет", failure.message)
            break
        }
        tasks.loadMyTasks()
        return taken
    }

    private suspend fun process(task: WorkerTask, cell: String, quantity: Int) {
        val barcode = task.metadata.getValue("barcode")
        tasks.startTask(task.id)
        var evidence = CompletionEvidence(quantity = quantity)
        for (code in listOf(barcode, cell)) {
            val outcome = scans.scanForTask(task, code)
            assertEquals("${outcome.headline}: ${outcome.details}", TaskScanStatus.MATCHED, outcome.status)
            evidence = evidence.withScan(outcome.serverResult, task, outcome.parsedCode)
        }
        assertEquals("COMPLETED", tasks.completeTask(task.id, evidence = evidence).status)
        expected.merge("$barcode@$cell", quantity, Int::plus)
        if (task.type == "PUT_AWAY") expected.merge("$barcode@DOCK-$run", -quantity, Int::plus)
    }

    private fun workFor(minutes: Int) {
        clock += minutes * 60_000L
        offlineMs += minutes * 60_000L
    }

    /** The clock goes back first, so that the offline hours end about now and the server accepts their times. */
    private fun goOffline(hours: Int) {
        clock = System.currentTimeMillis() - hours * 3_600_000L
        networkUp = false
    }

    private suspend fun goOnline(expectQueued: Int): Long {
        restart()
        assertEquals("everything done offline is queued", expectQueued, tasks.counts().pending)
        clock = System.currentTimeMillis()
        networkUp = true
        loseNextAnswer = true
        val from = System.nanoTime()
        var rounds = 0
        do tasks.syncNow() while (tasks.counts().pending > 0 && ++rounds < 20)
        val spentMs = (System.nanoTime() - from) / 1_000_000
        assertEquals("refused: ${tasks.problems().map { it.errorMessage }}", OutboxCounts(0, 0), tasks.counts())
        return spentMs
    }

    // ── The network between the terminal and the server ──────────────────────

    /** The terminal's client behind a switch. An answer can also be lost after the server has done the work. */
    private val api = WmsClient(
        OkHttpClient.Builder().addInterceptor { chain ->
            if (!networkUp) throw IOException("offline")
            val response = chain.proceed(chain.request())
            if (loseNextAnswer && chain.request().url.encodedPath.endsWith("/sync/push")) {
                loseNextAnswer = false
                response.close()
                throw IOException("answer lost")
            }
            response
        }.build(),
    )

    // ── The office side: what a manager prepares in the web panel ────────────

    private val http = OkHttpClient()
    private var adminToken = ""
    private var workerId = ""

    private fun office(method: String, path: String, body: String?): JsonObject {
        val request = Request.Builder().url("${server.baseUrl}/$path")
            .method(method, body?.toRequestBody("application/json".toMediaType()))
            .apply { if (adminToken.isNotEmpty()) header("Authorization", "Bearer $adminToken") }
            .build()
        http.newCall(request).execute().use { response ->
            val text = response.body!!.string()
            check(response.isSuccessful) { "$method $path: ${response.code} $text" }
            if (text.isEmpty()) return JsonObject(emptyMap())
            return Json.parseToJsonElement(text).jsonObject
        }
    }

    private fun create(path: String, body: String): String =
        office("POST", path, body).getValue("data").jsonObject.getValue("id").jsonPrimitive.content

    private fun prepareWarehouse(workerEmail: String, pin: String): String {
        adminToken = office(
            "POST", "auth/login",
            """{"email":"${server.adminEmail}","password":"${server.adminPassword}","tenantSlug":"${server.tenantSlug}"}""",
        ).getValue("data").jsonObject.getValue("accessToken").jsonPrimitive.content

        val warehouse = create("warehouses", """{"name":"Смена $run","code":"W$run"}""")
        fun cells(zone: String, type: String, codes: List<String>) {
            val zoneId = create("warehouses/$warehouse/zones", """{"name":"$zone","code":"$zone","type":"$type"}""")
            val list = codes.joinToString(",") { """{"code":"$it","barcode":"$it"}""" }
            office("POST", "warehouses/$warehouse/cells/bulk", """{"zoneId":"$zoneId","cells":[$list]}""")
        }
        cells("DOCK", "RECEIVING", listOf("DOCK-$run"))
        cells("STORE", "STORAGE", (1..6).map { "S$it-$run" })
        workerId = create(
            "employees",
            """{"email":"$workerEmail","password":"Shift-$run-Aa1!","pin":"$pin","firstName":"Смена","lastName":"Тест","role":"WORKER","warehouseId":"$warehouse"}""",
        )
        // Without it the terminal cannot tell the warehouse until a manager assigns the first task.
        office("PUT", "employees/$workerId/warehouse-access", """{"warehouseIds":["$warehouse"]}""")
        (0 until LINES).map { i ->
            create("inventory/products", """{"sku":"SKU-$run-$i","name":"Товар $i","barcode":"BC-$run-$i"}""")
        }.chunked(10).forEach { products ->
            val items = products.joinToString(",") { """{"productId":"$it","requestedQuantity":10}""" }
            val order = create("orders", """{"warehouseId":"$warehouse","type":"INBOUND","items":[$items]}""")
            office("POST", "orders/$order/confirm", "{}")
        }
        return warehouse
    }

    private fun stockOnServer(warehouseId: String, barcodes: List<String>): Map<String, Int> {
        val stock = sortedMapOf<String, Int>()
        for (barcode in barcodes) {
            api.scanInventory(server.baseUrl, adminToken, barcode, warehouseId).inventoryItems
                .filter { it.quantity > 0 }
                .forEach { stock.merge("$barcode@${it.cellCode}", it.quantity.toInt(), Int::plus) }
        }
        return stock
    }

    private class MemorySessions : SessionStorage {
        private var session: AuthSession? = null
        override fun baseUrl() = session?.baseUrl.orEmpty()
        override fun lastTenantSlug() = session?.tenantSlug.orEmpty()
        override fun lastEmail() = session?.email.orEmpty()
        override fun loadSession() = session
        override fun saveSession(session: AuthSession) {
            this.session = session
        }
        override fun clearSession() {
            session = null
        }
    }

    private companion object {
        const val LINES = 40
    }
}
