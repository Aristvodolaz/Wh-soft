package com.wmsplatform.data

import com.wmsplatform.api.ScannedProduct
import com.wmsplatform.api.ScannedStockItem
import com.wmsplatform.api.ServerScanResult
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.api.workerTaskFromJson
import com.wmsplatform.scanner.HardwareScannerDispatcher
import com.wmsplatform.scanner.ScanIntentExtras
import com.wmsplatform.scanner.parseScanCode
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class TaskEvidenceTest {
    private fun task(type: String, from: String? = null, to: String? = null) = WorkerTask(
        id = "t", title = "t", type = type, status = "IN_PROGRESS", priority = "NORMAL", description = null,
        quantity = 3.0, warehouseId = "wh", fromCellId = from, toCellId = to, productId = "p",
    )

    private fun stock(id: String, cell: String, lot: String? = null, qty: Double = 3.0) =
        ScannedStockItem(id, "p", "SKU", "P", cell, cell, qty, 0.0, qty, lot, null, null)

    private fun product(vararg items: ScannedStockItem) =
        ServerScanResult("PRODUCT", ScannedProduct("p", "SKU", "P", null, "шт"), null, null, items.toList())

    private fun cell(id: String) = ServerScanResult("CELL", null, id, null, emptyList(), id)

    private fun scan(task: WorkerTask, vararg scans: ServerScanResult) =
        scans.fold(CompletionEvidence()) { evidence, it -> evidence.withScan(it, task) }

    @Test
    fun putAwayTakesTheStockFromTheSourceCellWhateverTheScanOrder() {
        val task = task("PUT_AWAY", from = "dock", to = "a1")
        val stock = product(stock("i1", "dock"), stock("i2", "a1"))
        val evidence = scan(task, cell("a1"), stock, cell("dock"))
        assertEquals("i1", evidence.inventoryItemId)
        assertEquals("a1", evidence.cellId)
        assertNull(missingEvidenceError("PUT_AWAY", "p", evidence))
    }

    @Test
    fun moveSendsTheSourceCellEvenIfTheDestinationIsScannedLast() {
        for (type in listOf("TRANSFER", "REPLENISH")) {
            val task = task(type, from = "a1", to = "b2")
            val evidence = scan(task, cell("a1"), product(stock("i1", "a1"), stock("i2", "b2")), cell("b2"))
            assertEquals(type, "a1", evidence.cellId)
            assertEquals(type, "i1", evidence.inventoryItemId)
        }
    }

    @Test
    fun countPicksTheLineByCellOrLotAndNeverGuesses() {
        val two = product(stock("i1", "a1", "L1", 4.0), stock("i2", "a2", "L2", 7.0))
        assertEquals("i2", scan(task("COUNT"), cell("a2"), two).inventoryItemId)
        val byLot = CompletionEvidence().withScan(two, task("COUNT"), parseScanCode("wms://product/SKU?lot=L1"))
        assertEquals("i1", byLot.inventoryItemId)
        assertEquals(4, byLot.expectedQuantity)
        assertNull(scan(task("COUNT"), two).inventoryItemId)
        assertNotNull(missingEvidenceError("COUNT", "p", scan(task("COUNT"), two)))
    }

    @Test
    fun receiveNeedsAProductAndACellAndTheOtherTypesNeedNoEvidence() {
        assertNotNull(missingEvidenceError("RECEIVE", "p", CompletionEvidence()))
        assertNull(missingEvidenceError("RECEIVE", "p", scan(task("RECEIVE", to = "r1"), cell("r1"))))
        for (type in listOf("PICK", "PACK", "TRANSFER", "REPLENISH", "INSPECT", "LOAD")) {
            assertNull(type, missingEvidenceError(type, "p", CompletionEvidence()))
        }
    }

    @Test
    fun emptyWrongCellIsAMismatch() {
        val outcome = verifyScanForTask(task("PUT_AWAY", from = "dock", to = "a1"), parseScanCode("C-9"), cell("z9"))
        assertEquals(TaskScanStatus.MISMATCH, outcome.status)
    }

    @Test
    fun gs1AsAScannerSendsItYieldsGtinLotExpiryAndSerial() {
        val parsed = parseScanCode("]d201046000000000081725123110LOT7\u001D21SN1")
        assertEquals("04600000000008", parsed.lookupCode)
        assertEquals("251231", parsed.expiryDate)
        assertEquals("LOT7", parsed.lotNumber)
        assertEquals("SN1", parsed.serialNumber)
        // Ordinary numeric codes stay as they are.
        assertEquals("0146000000008", parseScanCode("0146000000008").lookupCode)
        assertEquals("0104600000000008999", parseScanCode("0104600000000008999").lookupCode)
    }

    @Test
    fun honeywellProfileWithTheSharedActionIsRead() {
        val extras = object : ScanIntentExtras {
            override fun getString(key: String) = if (key == "data") "4600000000008" else null
            override fun getByteArray(key: String): ByteArray? = null
            override fun getInt(key: String, defaultValue: Int) = defaultValue
        }
        val event = HardwareScannerDispatcher().dispatchIntent("com.wmsplatform.SCAN_ACTION", extras)
        assertEquals("4600000000008", event?.rawValue)
    }

    @Test
    fun taskOfAnUnknownTypeWithNewFieldsStillOpens() {
        val task = workerTaskFromJson(
            """{"id":"t","title":"x","type":"CYCLE_AUDIT","status":"ON_HOLD","priority":"P9",
               "quantity":"2","newField":{"a":1},"metadata":{"tags":["a"],"deep":{"b":2},"zone":"A"}}""",
        )
        assertEquals("CYCLE_AUDIT", task.type)
        assertEquals(mapOf("zone" to "A"), task.metadata)
        assertEquals(2, buildTaskSteps(task).size)
        assertNull(missingEvidenceError(task.type, task.productId, CompletionEvidence()))
    }
}
