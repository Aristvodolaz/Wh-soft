package com.wmsplatform.scanner

import com.wmsplatform.api.ApiException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class ScanCodeParserTest {
    @Test
    fun parsesPlain1dBarcodeAndZxingFormats() {
        val parsed = parseScanCode(" 5901234123457 \r\n", scanFormatFromZxing("EAN_13"))

        assertEquals("5901234123457", parsed.lookupCode)
        assertEquals(ScanCodeFormat.BARCODE_1D, parsed.format)
        assertNull(parsed.expectedKind)
        assertEquals(ScanCodeFormat.QR_CODE, scanFormatFromZxing("QR_CODE"))
        assertEquals(ScanCodeFormat.DATA_MATRIX, scanFormatFromZxing("DATA_MATRIX"))
    }

    @Test
    fun parsesJsonQrForProductCellAndTask() {
        val productQr = parseScanCode(
            """{"sku":"SKU-009","lotNumber":"LOT-42","serialNumber":"SN-7","expiryDate":"2027-06-01"}""",
        )
        assertEquals(ScanCodeFormat.QR_CODE, productQr.format)
        assertEquals(ScanTargetKind.PRODUCT, productQr.expectedKind)
        assertEquals("SKU-009", productQr.lookupCode)
        assertEquals("LOT-42", productQr.lotNumber)
        assertEquals("SN-7", productQr.serialNumber)
        assertEquals("2027-06-01", productQr.expiryDate)

        val cellQr = parseScanCode("""{"cellCode":"A-01-02","zone":"A"}""")
        assertEquals(ScanTargetKind.CELL, cellQr.expectedKind)
        assertEquals("A-01-02", cellQr.lookupCode)
        assertEquals("A", cellQr.zoneCode)

        val taskQr = parseScanCode("""{"taskId":"task-uuid-1"}""")
        assertEquals(ScanTargetKind.TASK, taskQr.expectedKind)
        assertEquals("task-uuid-1", taskQr.taskId)
    }

    @Test
    fun parsesWmsUriPrefixedAndGs1Codes() {
        val uriCell = parseScanCode("wms://cell/B-02-01?zone=B")
        assertEquals(ScanTargetKind.CELL, uriCell.expectedKind)
        assertEquals("B-02-01", uriCell.lookupCode)
        assertEquals("B", uriCell.zoneCode)

        val uriTask = parseScanCode("wms://task/task-99")
        assertEquals(ScanTargetKind.TASK, uriTask.expectedKind)
        assertEquals("task-99", uriTask.taskId)

        val prefixed = parseScanCode("CELL:C-04-01")
        assertEquals(ScanTargetKind.CELL, prefixed.expectedKind)
        assertEquals("C-04-01", prefixed.lookupCode)

        val gs1 = parseScanCode("(01)05901234123457(10)LOT9(21)SN55(17)280101")
        assertEquals(ScanCodeFormat.DATA_MATRIX, gs1.format)
        assertEquals(ScanTargetKind.PRODUCT, gs1.expectedKind)
        assertEquals("05901234123457", gs1.lookupCode)
        assertEquals("LOT9", gs1.lotNumber)
        assertEquals("SN55", gs1.serialNumber)
        assertEquals("280101", gs1.expiryDate)
    }

    @Test
    fun rejectsBlankScanCode() {
        assertThrows(ApiException::class.java) {
            parseScanCode("   \n ")
        }
    }
}
