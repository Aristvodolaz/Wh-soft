package com.wmsplatform.api

import com.sun.net.httpserver.HttpServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Before
import org.junit.Test
import java.net.InetSocketAddress
import java.nio.charset.StandardCharsets

class WmsClientTest {
    private lateinit var server: HttpServer
    private lateinit var baseUrl: String
    private val client = WmsClient()

    private val seenAuthHeaders = mutableListOf<String?>()
    private val seenPaths = mutableListOf<String>()
    private val seenBodies = mutableListOf<String>()

    private var nextStatus = 200
    private var nextBody = "{}"

    @Before
    fun setUp() {
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/") { exchange ->
            seenPaths += "${exchange.requestMethod} ${exchange.requestURI.path}"
            seenAuthHeaders += exchange.requestHeaders.getFirst("Authorization")
            seenBodies += exchange.requestBody.readBytes().toString(StandardCharsets.UTF_8)

            val bytes = nextBody.toByteArray(StandardCharsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(nextStatus, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }
        server.start()
        baseUrl = "http://127.0.0.1:${server.address.port}/api/v1"
    }

    @After
    fun tearDown() {
        server.stop(0)
    }

    @Test
    fun loginWithPinPostsMobilePinEndpointAndParsesTokens() {
        nextStatus = 200
        nextBody = """
            {
              "success": true,
              "data": {
                "accessToken": "acc-1",
                "refreshToken": "ref-1",
                "role": "WORKER",
                "expiresIn": 3600
              }
            }
        """.trimIndent()

        val result = client.loginWithPin(baseUrl, "worker@acme.com", "1234", "acme")

        assertEquals(listOf("POST /api/v1/auth/mobile-pin"), seenPaths)
        assertEquals("acc-1", result.accessToken)
        assertEquals("ref-1", result.refreshToken)
        assertEquals("WORKER", result.role)
        assertEquals(3600, result.expiresIn)
    }

    @Test
    fun forbiddenResponsePreservesStatusCode403() {
        nextStatus = 403
        nextBody = """{"statusCode":403,"message":"PIN authentication is only available for warehouse workers"}"""

        val error = assertThrows(ApiException::class.java) {
            client.loginWithPin(baseUrl, "manager@acme.com", "1234", "acme")
        }

        assertEquals(403, error.statusCode)
        // The worker reads Russian: an English server text gives way to the action that failed.
        assertEquals("Вход по PIN не выполнен (403)", error.message)
    }

    @Test
    fun refreshAndLogoutSendBearerTokensAndPreserve401StatusCode() {
        nextStatus = 200
        nextBody = """
            {
              "success": true,
              "data": {
                "accessToken": "acc-2",
                "refreshToken": "ref-2",
                "role": "WORKER",
                "expiresIn": 1800
              }
            }
        """.trimIndent()

        val rotated = client.refresh(baseUrl, "ref-1")
        assertEquals("acc-2", rotated.accessToken)
        assertEquals("Bearer ref-1", seenAuthHeaders.last())
        assertEquals("POST /api/v1/auth/refresh", seenPaths.last())

        nextStatus = 200
        nextBody = """{"success":true,"data":{"revoked":true}}"""
        client.logout(baseUrl, "acc-2")
        assertEquals("Bearer acc-2", seenAuthHeaders.last())
        assertEquals("POST /api/v1/auth/logout", seenPaths.last())

        nextStatus = 401
        nextBody = """{"statusCode":401,"message":"Session is no longer valid"}"""
        val unauthorized = assertThrows(ApiException::class.java) {
            client.myTasks(baseUrl, "acc-2")
        }
        assertEquals(401, unauthorized.statusCode)
        assertEquals("Не удалось загрузить задачи (401)", unauthorized.message)
    }

    @Test
    fun taskLifecycleEndpointsSendExpectedMethodsPathsHeadersAndPayloads() {
        val seenUris = mutableListOf<String>()
        server.removeContext("/")
        server.createContext("/") { exchange ->
            val query = exchange.requestURI.rawQuery?.let { "?$it" }.orEmpty()
            seenUris += "${exchange.requestMethod} ${exchange.requestURI.path}$query"
            seenAuthHeaders += exchange.requestHeaders.getFirst("Authorization")
            seenBodies += exchange.requestBody.readBytes().toString(StandardCharsets.UTF_8)

            val bytes = nextBody.toByteArray(StandardCharsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(nextStatus, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }

        nextStatus = 200
        nextBody = """{"success":true,"data":{"items":[],"nextCursor":"next-1"}}"""
        val page = client.myTasks(baseUrl, "tok-1", cursor = "cur-1", limit = 20, search = "PICK")
        assertEquals("next-1", page.nextCursor)

        fun taskJson(status: String, notes: String? = null): String {
            val notesJson = if (notes == null) "null" else "\"$notes\""
            return """{"success":true,"data":{"id":"t-1","type":"PICK","status":"$status","priority":"URGENT","title":"Сборка","notes":$notesJson}}"""
        }

        nextBody = taskJson("PENDING")
        assertEquals("PENDING", client.getTask(baseUrl, "tok-1", "t-1").status)

        nextBody = taskJson("ASSIGNED")
        assertEquals("ASSIGNED", client.claimTask(baseUrl, "tok-1", "t-1").status)

        nextBody = taskJson("IN_PROGRESS")
        assertEquals("IN_PROGRESS", client.startTask(baseUrl, "tok-1", "t-1").status)

        nextBody = taskJson("COMPLETED", "Собрано полностью")
        val completed = client.completeTask(baseUrl, "tok-1", "t-1", "Собрано полностью")
        assertEquals("COMPLETED", completed.status)
        assertEquals("Собрано полностью", completed.notes)

        nextBody = taskJson("FAILED", "Товар не найден в ячейке")
        val failed = client.failTask(baseUrl, "tok-1", "t-1", "Товар не найден в ячейке")
        assertEquals("FAILED", failed.status)

        assertEquals(
            listOf(
                "GET /api/v1/tasks/my?cursor=cur-1&limit=20&search=PICK",
                "GET /api/v1/tasks/t-1",
                "POST /api/v1/tasks/t-1/claim",
                "POST /api/v1/tasks/t-1/start",
                "POST /api/v1/tasks/t-1/complete",
                "POST /api/v1/tasks/t-1/fail",
            ),
            seenUris,
        )
        assertEquals("{\"notes\":\"Собрано полностью\"}", seenBodies[seenBodies.size - 2])
        assertEquals("{\"notes\":\"Товар не найден в ячейке\"}", seenBodies.last())
    }

    @Test
    fun unprocessableTransition422PreservesStatusCodeAndMessage() {
        nextStatus = 422
        nextBody = """{"statusCode":422,"message":"Сначала возьмите задание (сейчас: ожидает)"}"""

        val err = assertThrows(ApiException::class.java) {
            client.startTask(baseUrl, "tok-1", "t-1")
        }

        assertEquals(422, err.statusCode)
        assertEquals("Сначала возьмите задание (сейчас: ожидает)", err.message)
    }

    @Test
    fun noConnectionAndForeignAnswerGiveRussianTextAndStayNetworkFailures() {
        nextStatus = 200
        nextBody = "<html>Wi-Fi login</html>"
        val portal = assertThrows(java.io.IOException::class.java) { client.myTasks(baseUrl, "tok-1") }
        assertEquals("Ответил не сервер склада. Проверьте подключение к сети", portal.message)

        val offline = assertThrows(java.io.IOException::class.java) { client.myTasks("http://127.0.0.1:1/api/v1", "tok-1") }
        assertEquals("Нет связи с сервером. Проверьте сеть и повторите", offline.message)
    }

    @Test
    fun nextFreeTaskAndOwnWarehouseUseTheServerRoutes() {
        nextStatus = 200
        nextBody = """{"data":{"read_warehouses":["wh-1"]}}"""
        assertEquals(listOf("wh-1"), client.myWarehouses(baseUrl, "tok-1"))
        nextBody = """{"data":{"read_warehouses":null}}"""
        assertEquals(emptyList<String>(), client.myWarehouses(baseUrl, "tok-1"))
        assertEquals("GET /api/v1/auth/me", seenPaths.last())

        nextBody = """{"data":{"id":"t-9","title":"Приёмка","type":"RECEIVE","status":"ASSIGNED"}}"""
        assertEquals("t-9", client.autoAssign(baseUrl, "tok-1", "wh-1", "RECEIVE").id)
        assertEquals("POST /api/v1/tasks/auto-assign", seenPaths.last())
    }

    @Test
    fun scanInventoryRequestsBarcodeEndpointAndHandles404() {
        val seenUris = mutableListOf<String>()
        server.removeContext("/")
        server.createContext("/") { exchange ->
            val query = exchange.requestURI.rawQuery?.let { "?$it" }.orEmpty()
            seenUris += "${exchange.requestMethod} ${exchange.requestURI.path}$query"
            val bytes = nextBody.toByteArray(StandardCharsets.UTF_8)
            exchange.responseHeaders.add("Content-Type", "application/json")
            exchange.sendResponseHeaders(nextStatus, bytes.size.toLong())
            exchange.responseBody.use { it.write(bytes) }
        }

        nextStatus = 200
        nextBody = """
            {
              "success": true,
              "data": {
                "matchType": "CELL",
                "cellCode": "A-01-01",
                "zoneCode": "GS-01",
                "inventoryItems": []
              }
            }
        """.trimIndent()
        val scan = client.scanInventory(baseUrl, "tok-1", "A-01-01", "wh-1")
        assertEquals("CELL", scan.matchType)
        assertEquals("A-01-01", scan.cellCode)
        assertEquals(listOf("GET /api/v1/inventory/scan?barcode=A-01-01&warehouseId=wh-1"), seenUris)

        nextStatus = 404
        nextBody = """{"statusCode":404,"message":"Barcode not found"}"""
        val notFound = assertThrows(ApiException::class.java) {
            client.scanInventory(baseUrl, "tok-1", "UNKNOWN", "wh-1")
        }
        assertEquals(404, notFound.statusCode)
    }
}
