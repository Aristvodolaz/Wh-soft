package com.wmsplatform.scanner

import com.wmsplatform.api.ApiException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import java.net.URLDecoder
import java.nio.charset.StandardCharsets
import java.util.Locale

enum class ScanCodeFormat {
    BARCODE_1D,
    QR_CODE,
    DATA_MATRIX,
    MANUAL,
    UNKNOWN,
}

enum class ScanTargetKind {
    PRODUCT,
    CELL,
    TASK,
    ORDER,
}

/** Normalized barcode or structured QR payload ready for server lookup and task validation. */
data class ParsedScanCode(
    val rawValue: String,
    val format: ScanCodeFormat,
    val lookupCode: String,
    val expectedKind: ScanTargetKind? = null,
    val lotNumber: String? = null,
    val serialNumber: String? = null,
    val expiryDate: String? = null,
    val taskId: String? = null,
    val orderId: String? = null,
    val zoneCode: String? = null,
)

private val json = Json { ignoreUnknownKeys = true }
private val GS1_AI_REGEX = Regex("\\((\\d{2})\\)([^(]+)")

/** Maps ZXing barcode format names to internal ScanCodeFormat categories. */
fun scanFormatFromZxing(formatName: String?): ScanCodeFormat = when (formatName?.uppercase(Locale.ROOT)) {
    "QR_CODE" -> ScanCodeFormat.QR_CODE
    "DATA_MATRIX" -> ScanCodeFormat.DATA_MATRIX
    "EAN_13", "EAN_8", "UPC_A", "UPC_E", "CODE_128", "CODE_39", "CODE_93", "ITF", "CODABAR" ->
        ScanCodeFormat.BARCODE_1D
    else -> ScanCodeFormat.UNKNOWN
}

/**
 * Parses 1D barcodes (EAN/UPC/Code-128/cell labels) and structured 2D QR / DataMatrix payloads
 * (JSON, wms:// URI, prefix tags CELL:/SKU:/TASK:, and GS1 Application Identifiers).
 */
fun parseScanCode(
    raw: String,
    format: ScanCodeFormat = ScanCodeFormat.UNKNOWN,
): ParsedScanCode {
    val prefix = AIM_PREFIX.find(raw.trimStart())?.value.orEmpty()
    val cleaned = raw.trimStart().removePrefix(prefix).replace("\r", "").replace("\n", "").trim()
    if (cleaned.isEmpty()) {
        throw ApiException("Пустой код сканирования")
    }

    if (cleaned.startsWith("{") && cleaned.endsWith("}")) {
        parseJsonQr(cleaned, format)?.let { return it }
    }

    if (cleaned.startsWith("wms://", ignoreCase = true)) {
        parseWmsUri(cleaned, format)?.let { return it }
    }

    parsePrefixedCode(cleaned, format)?.let { return it }

    if (cleaned.contains("(01)")) {
        parseGs1Code(cleaned, format)?.let { return it }
    }

    parseRawGs1(cleaned, format, marked = prefix in GS1_PREFIXES || raw.contains(GS))?.let { return it }

    return ParsedScanCode(
        rawValue = cleaned,
        format = format,
        lookupCode = cleaned,
    )
}

/** The separator a scanner sends for FNC1 after a field of variable length. */
internal const val GS = '\u001D'

/** "]" and two characters name the symbology when the scanner is set to send it. No label starts this way. */
private val AIM_PREFIX = Regex("^][A-Za-z][0-9A-Fa-f]")
private val GS1_PREFIXES = setOf("]C1", "]d2", "]Q3", "]e0")

/** Digits after the first two of an AI whose length is fixed: no GS follows such a field. */
private val GS1_FIXED = mapOf("00" to 18, "01" to 14, "02" to 14, "03" to 14, "04" to 16, "20" to 2, "41" to 14) +
    (11..19).associate { "$it" to 6 } + (31..36).associate { "$it" to 8 }

/**
 * GS1 as a hardware scanner transmits it: no parentheses, variable fields end with the GS character.
 * [marked] = the code itself says it is GS1 (prefix or GS): then fields may come in any order and unknown
 * ones, such as the crypto tail of a marking code, are skipped. Otherwise it must start with a GTIN and
 * parse completely, or it stays an ordinary barcode.
 */
private fun parseRawGs1(cleaned: String, originalFormat: ScanCodeFormat, marked: Boolean): ParsedScanCode? {
    var rest = cleaned.trimStart(GS)
    // 16 = "01" and a 14-digit GTIN; a plain EAN-13 or ITF-14 is shorter.
    if (rest.length < 16 || !(marked || rest.startsWith("01"))) return null
    val values = mutableMapOf<String, String>()
    while (rest.isNotEmpty()) {
        val ai = rest.take(2)
        rest = rest.drop(2)
        if (ai.length < 2 || !ai.all(Char::isDigit)) return null
        val fixed = GS1_FIXED[ai]
        val value = when {
            fixed != null -> rest.take(fixed).takeIf { it.length == fixed && it.all(Char::isDigit) }
            marked || ai == "10" || ai == "21" -> rest.substringBefore(GS).takeIf { it.isNotEmpty() }
            else -> null
        } ?: return null
        values[ai] = value
        rest = rest.drop(value.length).trimStart(GS)
    }
    return ParsedScanCode(
        rawValue = cleaned,
        format = originalFormat,
        lookupCode = values["01"] ?: return null,
        expectedKind = ScanTargetKind.PRODUCT,
        lotNumber = values["10"],
        serialNumber = values["21"],
        expiryDate = values["17"],
    )
}

private fun parseJsonQr(cleaned: String, originalFormat: ScanCodeFormat): ParsedScanCode? {
    val obj = try {
        json.parseToJsonElement(cleaned).jsonObject
    } catch (_: Exception) {
        return null
    }

    val effectiveFormat = if (originalFormat == ScanCodeFormat.UNKNOWN || originalFormat == ScanCodeFormat.MANUAL) {
        ScanCodeFormat.QR_CODE
    } else {
        originalFormat
    }

    val productCode = obj.firstString("barcode", "gtin", "sku", "productCode")
    val cellCode = obj.firstString("cellCode", "cell", "bin")
    val zoneCode = obj.firstString("zoneCode", "zone")
    val lot = obj.firstString("lotNumber", "lot")
    val serial = obj.firstString("serialNumber", "serial", "sn")
    val expiry = obj.firstString("expiryDate", "expiry", "exp")
    val taskId = obj.firstString("taskId")
    val orderId = obj.firstString("orderId")
    val explicitKind = when (obj.firstString("type", "kind")?.uppercase(Locale.ROOT)) {
        "PRODUCT" -> ScanTargetKind.PRODUCT
        "CELL" -> ScanTargetKind.CELL
        "TASK" -> ScanTargetKind.TASK
        "ORDER" -> ScanTargetKind.ORDER
        else -> null
    }

    val (kind, lookup) = when {
        explicitKind == ScanTargetKind.TASK && !taskId.isNullOrBlank() -> ScanTargetKind.TASK to taskId
        explicitKind == ScanTargetKind.CELL && !cellCode.isNullOrBlank() -> ScanTargetKind.CELL to cellCode
        explicitKind == ScanTargetKind.PRODUCT && !productCode.isNullOrBlank() -> ScanTargetKind.PRODUCT to productCode
        !productCode.isNullOrBlank() -> ScanTargetKind.PRODUCT to productCode
        !cellCode.isNullOrBlank() -> ScanTargetKind.CELL to cellCode
        !taskId.isNullOrBlank() -> ScanTargetKind.TASK to taskId
        !orderId.isNullOrBlank() -> ScanTargetKind.ORDER to orderId
        else -> return null
    }

    return ParsedScanCode(
        rawValue = cleaned,
        format = effectiveFormat,
        lookupCode = lookup,
        expectedKind = kind,
        lotNumber = lot,
        serialNumber = serial,
        expiryDate = expiry,
        taskId = taskId,
        orderId = orderId,
        zoneCode = zoneCode,
    )
}

private fun parseWmsUri(cleaned: String, originalFormat: ScanCodeFormat): ParsedScanCode? {
    val withoutScheme = cleaned.substring("wms://".length)
    val querySplit = withoutScheme.split('?', limit = 2)
    val pathSegments = querySplit[0].trim('/').split('/')
    if (pathSegments.size < 2) return null

    val typeToken = pathSegments[0].lowercase(Locale.ROOT)
    val valueToken = decodeUrl(pathSegments[1]).trim()
    if (valueToken.isEmpty()) return null

    val queryParams = if (querySplit.size > 1) parseQueryParams(querySplit[1]) else emptyMap()
    val effectiveFormat = if (originalFormat == ScanCodeFormat.UNKNOWN || originalFormat == ScanCodeFormat.MANUAL) {
        ScanCodeFormat.QR_CODE
    } else {
        originalFormat
    }

    val expectedKind = when (typeToken) {
        "product", "sku", "item" -> ScanTargetKind.PRODUCT
        "cell", "bin", "location" -> ScanTargetKind.CELL
        "task" -> ScanTargetKind.TASK
        "order" -> ScanTargetKind.ORDER
        else -> return null
    }

    return ParsedScanCode(
        rawValue = cleaned,
        format = effectiveFormat,
        lookupCode = valueToken,
        expectedKind = expectedKind,
        lotNumber = queryParams["lot"] ?: queryParams["lotNumber"],
        serialNumber = queryParams["serial"] ?: queryParams["serialNumber"],
        expiryDate = queryParams["expiry"] ?: queryParams["expiryDate"],
        taskId = if (expectedKind == ScanTargetKind.TASK) valueToken else queryParams["taskId"],
        orderId = if (expectedKind == ScanTargetKind.ORDER) valueToken else queryParams["orderId"],
        zoneCode = queryParams["zone"] ?: queryParams["zoneCode"],
    )
}

private fun parsePrefixedCode(cleaned: String, format: ScanCodeFormat): ParsedScanCode? {
    val colonIndex = cleaned.indexOf(':')
    if (colonIndex <= 0) return null

    val prefix = cleaned.substring(0, colonIndex).trim().uppercase(Locale.ROOT)
    val value = cleaned.substring(colonIndex + 1).trim()
    if (value.isEmpty()) return null

    val kind = when (prefix) {
        "CELL", "BIN", "LOC" -> ScanTargetKind.CELL
        "SKU", "EAN", "BARCODE", "PRODUCT", "GTIN" -> ScanTargetKind.PRODUCT
        "TASK" -> ScanTargetKind.TASK
        "ORDER" -> ScanTargetKind.ORDER
        else -> return null
    }

    return ParsedScanCode(
        rawValue = cleaned,
        format = format,
        lookupCode = value,
        expectedKind = kind,
        taskId = if (kind == ScanTargetKind.TASK) value else null,
        orderId = if (kind == ScanTargetKind.ORDER) value else null,
    )
}

private fun parseGs1Code(cleaned: String, originalFormat: ScanCodeFormat): ParsedScanCode? {
    val matches = GS1_AI_REGEX.findAll(cleaned).toList()
    if (matches.isEmpty()) return null

    val aiValues = mutableMapOf<String, String>()
    matches.forEach { match ->
        val ai = match.groupValues[1]
        val value = match.groupValues[2].trim()
        if (value.isNotEmpty()) aiValues[ai] = value
    }
    val gtin = aiValues["01"] ?: return null

    val effectiveFormat = if (originalFormat == ScanCodeFormat.UNKNOWN) {
        ScanCodeFormat.DATA_MATRIX
    } else {
        originalFormat
    }

    return ParsedScanCode(
        rawValue = cleaned,
        format = effectiveFormat,
        lookupCode = gtin,
        expectedKind = ScanTargetKind.PRODUCT,
        lotNumber = aiValues["10"],
        serialNumber = aiValues["21"],
        expiryDate = aiValues["17"],
    )
}

private fun parseQueryParams(rawQuery: String): Map<String, String> {
    if (rawQuery.isBlank()) return emptyMap()
    return rawQuery.split('&')
        .mapNotNull { pair ->
            val parts = pair.split('=', limit = 2)
            if (parts.isEmpty() || parts[0].isBlank()) return@mapNotNull null
            val key = decodeUrl(parts[0].trim())
            val value = if (parts.size > 1) decodeUrl(parts[1].trim()) else ""
            if (value.isBlank()) null else key to value
        }
        .toMap()
}

private fun decodeUrl(value: String): String {
    return try {
        URLDecoder.decode(value, StandardCharsets.UTF_8.name())
    } catch (_: Exception) {
        value
    }
}

private fun JsonObject.firstString(vararg keys: String): String? {
    keys.forEach { key ->
        val element = this[key] as? JsonPrimitive ?: return@forEach
        if (element is JsonNull) return@forEach
        val text = element.contentOrNull?.trim()
        if (!text.isNullOrEmpty()) return text
    }
    return null
}
