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
    fun gs1FieldsComeInAnyOrderAndUnknownOnesAreSkipped() {
        val gs = '\u001D'
        val crate = parseScanCode("]C100123456789012345678" + "0105901234123457" + "10LOT-9" + gs + "17280101" + "21SN5")
        assertEquals("05901234123457", crate.lookupCode)
        assertEquals("LOT-9", crate.lotNumber)
        assertEquals("280101", crate.expiryDate)
        assertEquals("SN5", crate.serialNumber)

        // A marking code: the crypto tail (91, 92) must not get into the serial number.
        val marked = parseScanCode("010590123412345721abc12" + gs + "91EE10" + gs + "92dGVzdA==")
        assertEquals("abc12", marked.serialNumber)
        assertNull(marked.lotNumber)
    }

    @Test
    fun aimPrefixOfAnOrdinaryBarcodeIsDropped() {
        assertEquals("5901234123457", parseScanCode("]E05901234123457").lookupCode)
        assertEquals("A-01-02", parseScanCode("]C0A-01-02").lookupCode)
    }

    @Test
    fun cameraReaderKeepsTheGs1Separators() {
        val content = "\u00F1" + "0105901234123457" + "10LOT9" + "\u00F1" + "17280101"
        val bits = com.google.zxing.oned.Code128Writer().encode(content, com.google.zxing.BarcodeFormat.CODE_128, 600, 1)
        val hints = mapOf(com.google.zxing.DecodeHintType.ASSUME_GS1 to true)
        val read = com.google.zxing.oned.Code128Reader().decodeRow(0, bits.getRow(0, null), hints).text

        val parsed = parseScanCode(read, scanFormatFromZxing("CODE_128"))
        assertEquals("LOT9", parsed.lotNumber)
        assertEquals("280101", parsed.expiryDate)
    }

    @Test
    fun rejectsBlankScanCode() {
        assertThrows(ApiException::class.java) {
            parseScanCode("   \n ")
        }
    }
}
