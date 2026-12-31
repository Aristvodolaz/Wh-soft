package com.wmsplatform.scanner

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.DEFAULT_API_BASE_URL
import com.wmsplatform.api.ScannedProduct
import com.wmsplatform.api.ScannedStockItem
import com.wmsplatform.api.ServerScanResult
import com.wmsplatform.api.TaskPage
import com.wmsplatform.api.TokenPayload
import com.wmsplatform.api.WmsApi
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.data.AuthSession
import com.wmsplatform.data.ScanController
import com.wmsplatform.data.SessionManager
import com.wmsplatform.data.SessionStorage
import com.wmsplatform.data.TaskScanStatus
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.charset.StandardCharsets

private class MapScanIntentExtras(
    private val strings: Map<String, String> = emptyMap(),
    private val bytes: Map<String, ByteArray> = emptyMap(),
    private val ints: Map<String, Int> = emptyMap(),
) : ScanIntentExtras {
    override fun getString(key: String): String? = strings[key]
    override fun getByteArray(key: String): ByteArray? = bytes[key]
    override fun getInt(key: String, defaultValue: Int): Int = ints[key] ?: defaultValue
}

class HardwareScannerAdaptersTest {
    @Test
    fun repeatedReadIsOneEventAndAClockSetBackDoesNotMuteTheScanner() {
        val dispatcher = HardwareScannerDispatcher()
        fun scan(code: String, atMs: Long) =
            dispatcher.acceptEvent(HardwareScanEvent(code, ScanCodeFormat.UNKNOWN, ScannerVendor.ZEBRA_DATAWEDGE, timestampMs = atMs))

        assertNotNull(scan("4600000000008", 100_000L))
        assertNull(scan("4600000000008", 100_050L))
        assertNotNull(scan("4600000000008", 40_000L))
    }

    @Test
    fun honeywellCodeLetterIsCaseSensitive() {
        fun format(codeId: String) = HoneywellIntentAdapter().let { adapter ->
            adapter.extract(adapter.supportedActions.first(), MapScanIntentExtras(mapOf("data" to "5901234123457", "codeId" to codeId)), 1L)
        }?.format
        assertEquals(ScanCodeFormat.BARCODE_1D, format("d"))
        assertEquals(ScanCodeFormat.BARCODE_1D, format("I"))
        assertEquals(ScanCodeFormat.DATA_MATRIX, format("w"))
        assertEquals(ScanCodeFormat.QR_CODE, format("s"))
    }

    @Test
    fun fastKeysAreAScannerAndSlowOnesAPerson() {
        val run = FastKeyRun()
        assertEquals(listOf(1, 2, 3, 4), listOf(100L, 110L, 120L, 130L).map(run::next))
        assertEquals(listOf(1, 1, 1), listOf(1_000L, 1_200L, 1_400L).map(run::next))
    }

    @Test
    fun zebraDataWedgeAdapterParses1dAndQrIntents() {
        val adapter = ZebraDataWedgeAdapter()

        val eanEvent = adapter.extract(
            action = "com.symbol.datawedge.api.RESULT_ACTION",
            extras = MapScanIntentExtras(
                strings = mapOf(
                    "com.symbol.datawedge.data_string" to " 5901234123457 ",
                    "com.symbol.datawedge.label_type" to "LABEL-TYPE-EAN13",
                ),
            ),
            nowMs = 1_000L,
        )
        assertNotNull(eanEvent)
        assertEquals(ScannerVendor.ZEBRA_DATAWEDGE, eanEvent?.vendor)
        assertEquals("5901234123457", eanEvent?.rawValue)
        assertEquals(ScanCodeFormat.BARCODE_1D, eanEvent?.format)

        val qrEvent = adapter.extract(
            action = "com.wmsplatform.SCAN_ACTION",
            extras = MapScanIntentExtras(
                strings = mapOf(
                    "com.symbol.datawedge.data_string" to """{"cellCode":"A-01-01"}""",
                    "com.symbol.datawedge.label_type" to "LABEL-TYPE-QRCODE",
                ),
            ),
            nowMs = 2_000L,
        )
        assertNotNull(qrEvent)
        assertEquals(ScanCodeFormat.QR_CODE, qrEvent?.format)
    }

    @Test
    fun honeywellIntentAdapterParsesEditDataAndScanResultIntents() {
        val adapter = HoneywellIntentAdapter()

        val editData = adapter.extract(
            action = "com.honeywell.decode.intent.action.EDIT_DATA",
            extras = MapScanIntentExtras(
                strings = mapOf(
                    "data" to "wms://cell/B-02-01",
                    "codeId" to "Q",
                ),
            ),
            nowMs = 1_500L,
        )
        assertNotNull(editData)
        assertEquals(ScannerVendor.HONEYWELL, editData?.vendor)
        assertEquals("wms://cell/B-02-01", editData?.rawValue)
        assertEquals(ScanCodeFormat.QR_CODE, editData?.format)

        val scanResult = adapter.extract(
            action = "com.honeywell.intent.action.SCAN_RESULT",
            extras = MapScanIntentExtras(
                strings = mapOf(
                    "SCAN_BARCODE1" to "4600123456789",
                    "SCAN_BARCODE_TYPE" to "CODE128",
                ),
            ),
            nowMs = 2_500L,
        )
        assertNotNull(scanResult)
        assertEquals("4600123456789", scanResult?.rawValue)
        assertEquals(ScanCodeFormat.BARCODE_1D, scanResult?.format)
    }

    @Test
    fun urovoIntentAdapterParsesStringAndLegacyByteArrayIntents() {
        val adapter = UrovoIntentAdapter()

        val stringEvent = adapter.extract(
            action = "android.intent.ACTION_DECODE_DATA",
            extras = MapScanIntentExtras(
                strings = mapOf(
                    "barcode_string" to "SKU-100",
                    "barcode_type" to "CODE_39",
                ),
            ),
            nowMs = 1_000L,
        )
        assertNotNull(stringEvent)
        assertEquals(ScannerVendor.UROVO, stringEvent?.vendor)
        assertEquals("SKU-100", stringEvent?.rawValue)
        assertEquals(ScanCodeFormat.BARCODE_1D, stringEvent?.format)

        val payloadBytes = "CELL:C-01-02\u0000\u0000".toByteArray(StandardCharsets.UTF_8)
        val byteEvent = adapter.extract(
            action = "urovo.rcv.message",
            extras = MapScanIntentExtras(
                bytes = mapOf("barocode" to payloadBytes),
                ints = mapOf("length" to "CELL:C-01-02".length),
            ),
            nowMs = 2_000L,
        )
        assertNotNull(byteEvent)
        assertEquals(ScannerVendor.UROVO, byteEvent?.vendor)
        assertEquals("CELL:C-01-02", byteEvent?.rawValue)
    }

    @Test
    fun dispatcherDebouncesDuplicateScansWithinWindowAndAllowsNext() {
        var clock = 10_000L
        val dispatcher = HardwareScannerDispatcher(debounceWindowMs = 800L, clockMs = { clock })
        val extras = MapScanIntentExtras(
            strings = mapOf("com.symbol.datawedge.data_string" to "5901234123457"),
        )

        val first = dispatcher.dispatchIntent("com.symbol.datawedge.api.RESULT_ACTION", extras)
        assertNotNull(first)

        clock = 10_350L
        val duplicate = dispatcher.dispatchIntent("com.symbol.datawedge.api.RESULT_ACTION", extras)
        assertNull(duplicate)

        clock = 10_900L
        val afterWindow = dispatcher.dispatchIntent("com.symbol.datawedge.api.RESULT_ACTION", extras)
        assertNotNull(afterWindow)

        val other = dispatcher.dispatchIntent(
            "android.intent.ACTION_DECODE_DATA",
            MapScanIntentExtras(strings = mapOf("barcode_string" to "OTHER-CODE")),
        )
        assertNotNull(other)
    }

    @Test
    fun dispatcherRejectsEmptyAndOversizedPayloadsFromUnauthenticatedBroadcasts() {
        val dispatcher = HardwareScannerDispatcher(clockMs = { 0L })
        val oversized = "A".repeat(MAX_RAW_VALUE_LENGTH + 1)
        assertNull(dispatcher.acceptEvent(HardwareScanEvent(oversized, ScanCodeFormat.UNKNOWN, ScannerVendor.ZEBRA_DATAWEDGE, timestampMs = 1L)))
        assertNull(dispatcher.acceptEvent(HardwareScanEvent("   ", ScanCodeFormat.UNKNOWN, ScannerVendor.ZEBRA_DATAWEDGE, timestampMs = 2L)))

        val atLimit = "B".repeat(MAX_RAW_VALUE_LENGTH)
        val accepted = dispatcher.acceptEvent(HardwareScanEvent(atLimit, ScanCodeFormat.UNKNOWN, ScannerVendor.ZEBRA_DATAWEDGE, timestampMs = 3L))
        assertNotNull(accepted)
    }

    @Test
    fun scanSenderPolicyRejectsForeignPackagesButAllowsVendorsOwnAndUnknown() {
        val own = "com.wmsplatform"
        assertTrue(isTrustedScanSender("com.symbol.datawedge", own))
        assertTrue(isTrustedScanSender("com.honeywell.decode.service", own))
        assertTrue(isTrustedScanSender(own, own))
        assertTrue(isTrustedScanSender(null, own))
        assertTrue(!isTrustedScanSender("com.evil.app", own))
        assertTrue(!isTrustedScanSender("com.symbol.evil.app".replace("symbol", "symbolx"), own))
    }

    @Test
    fun keyboardWedgeBufferCapturesFastScannerBurstAndIgnoresSlowTyping() {
        val wedge = KeyboardWedgeBuffer(maxInterCharGapMs = 120L, minBarcodeLength = 3)

        // Fast burst (15ms per char)
        var t = 1_000L
        "SKU-42".forEach { ch ->
            wedge.onChar(ch, t)
            t += 15L
        }
        val accepted = wedge.onCommit(t + 10L)
        assertNotNull(accepted)
        assertEquals("SKU-42", accepted?.rawValue)
        assertEquals(ScannerVendor.KEYBOARD_WEDGE, accepted?.vendor)

        // Slow manual typing (>120ms pause resets buffer before last 2 chars -> below min length)
        wedge.onChar('A', 2_000L)
        wedge.onChar('B', 2_050L)
        wedge.onChar('C', 2_400L)
        wedge.onChar('D', 2_430L)
        assertNull(wedge.onCommit(2_440L))
    }

    @Test
    fun detectDeviceVendorIdentifiesZebraHoneywellUrovoAndGenericPhones() {
        assertEquals(ScannerVendor.ZEBRA_DATAWEDGE, detectDeviceVendor("Zebra Technologies", "TC21"))
        assertEquals(ScannerVendor.ZEBRA_DATAWEDGE, detectDeviceVendor("Symbol", "MC33"))
        assertEquals(ScannerVendor.HONEYWELL, detectDeviceVendor("Honeywell", "EDA51"))
        assertEquals(ScannerVendor.UROVO, detectDeviceVendor("UROVO", "DT50"))
        assertNull(detectDeviceVendor("Xiaomi", "2201117PG"))
    }

    @Test
    fun zebraDataWedgeIntentFlowsEndToEndIntoScanController() = runBlocking {
        val dispatcher = HardwareScannerDispatcher(clockMs = { 5_000L })
        val event = dispatcher.dispatchIntent(
            "com.symbol.datawedge.api.RESULT_ACTION",
            MapScanIntentExtras(
                strings = mapOf(
                    "com.symbol.datawedge.data_string" to """{"sku":"SKU-1","lotNumber":"LOT-DW"}""",
                    "com.symbol.datawedge.label_type" to "LABEL-TYPE-QRCODE",
                ),
            ),
        )!!

        val storage = object : SessionStorage {
            private var s: AuthSession? = AuthSession(
                DEFAULT_API_BASE_URL,
                "blueprint-log",
                "worker@blueprint.com",
                "acc-1",
                "ref-1",
                "WORKER",
                10_000_000L,
            )

            override fun baseUrl() = DEFAULT_API_BASE_URL
            override fun lastTenantSlug() = "blueprint-log"
            override fun lastEmail() = "worker@blueprint.com"
            override fun loadSession() = s
            override fun saveSession(session: AuthSession) {
                s = session
            }

            override fun clearSession() {
                s = null
            }
        }
        val fakeApi = object : WmsApi {
            override fun login(baseUrl: String, email: String, password: String, tenantSlug: String): TokenPayload =
                throw ApiException("unused")

            override fun loginWithPin(baseUrl: String, email: String, pin: String, tenantSlug: String): TokenPayload =
                throw ApiException("unused")

            override fun refresh(baseUrl: String, refreshToken: String): TokenPayload =
                throw ApiException("unused")

            override fun logout(baseUrl: String, accessToken: String) = Unit

            override fun myTasks(
                baseUrl: String,
                accessToken: String,
                cursor: String?,
                limit: Int?,
                search: String?,
            ): TaskPage = TaskPage(emptyList(), null)

            override fun getTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask =
                throw ApiException("unused")

            override fun claimTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask =
                throw ApiException("unused")

            override fun autoAssign(baseUrl: String, accessToken: String, warehouseId: String, type: String?): WorkerTask =
                throw UnsupportedOperationException()

            override fun startTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask =
                throw ApiException("unused")

            override fun completeTask(
                baseUrl: String,
                accessToken: String,
                taskId: String,
                notes: String?,
            ): WorkerTask = throw ApiException("unused")

            override fun failTask(baseUrl: String, accessToken: String, taskId: String, reason: String): WorkerTask =
                throw ApiException("unused")

            override fun scanInventory(
                baseUrl: String,
                accessToken: String,
                barcode: String,
                warehouseId: String,
            ): ServerScanResult {
                assertEquals("SKU-1", barcode)
                return ServerScanResult(
                    matchType = "PRODUCT",
                    product = ScannedProduct("prod-1", "SKU-1", "Фитинг", "5901", "PIECE"),
                    cellCode = null,
                    zoneCode = null,
                    inventoryItems = listOf(
                        ScannedStockItem("i-1", "prod-1", "SKU-1", "Фитинг", "cell-1", "A-1", 10.0, 0.0, 10.0, "LOT-DW", null, null),
                    ),
                )
            }
        }

        val controller = ScanController(fakeApi, SessionManager(fakeApi, storage, clockMs = { 1_000L }))
        val task = WorkerTask(
            id = "task-1",
            title = "Отбор фитинга",
            type = "PICK",
            status = "IN_PROGRESS",
            priority = "HIGH",
            description = null,
            quantity = 2.0,
            warehouseId = "wh-1",
            productId = "prod-1",
        )

        val outcome = controller.scanForTask(task, event.rawValue, event.format)
        assertEquals(TaskScanStatus.MATCHED, outcome.status)
        assertTrue(outcome.auditNote?.contains("LOT-DW") == true)
    }
}
