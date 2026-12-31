package com.wmsplatform.scanner

import java.nio.charset.StandardCharsets
import java.util.Locale

enum class ScannerVendor {
    ZEBRA_DATAWEDGE,
    HONEYWELL,
    UROVO,
    KEYBOARD_WEDGE,
}

/** Normalized scan payload emitted by an industrial terminal Intent or HID keyboard wedge. */
data class HardwareScanEvent(
    val rawValue: String,
    val format: ScanCodeFormat,
    val vendor: ScannerVendor,
    val symbology: String? = null,
    val timestampMs: Long = System.currentTimeMillis(),
)

/** Abstraction over Android Intent extras so vendor adapters are unit-tested on the JVM. */
interface ScanIntentExtras {
    fun getString(key: String): String?
    fun getByteArray(key: String): ByteArray?
    fun getInt(key: String, defaultValue: Int = -1): Int
}

interface HardwareScanAdapter {
    val vendor: ScannerVendor
    val supportedActions: Set<String>
    fun extract(action: String, extras: ScanIntentExtras, nowMs: Long): HardwareScanEvent?
}

/** Zebra DataWedge Intent output adapter (default and custom WMS actions). */
class ZebraDataWedgeAdapter : HardwareScanAdapter {
    override val vendor: ScannerVendor = ScannerVendor.ZEBRA_DATAWEDGE
    override val supportedActions: Set<String> = setOf(
        "com.symbol.datawedge.api.RESULT_ACTION",
        "com.wmsplatform.SCAN_ACTION",
    )

    override fun extract(action: String, extras: ScanIntentExtras, nowMs: Long): HardwareScanEvent? {
        if (!supportedActions.contains(action)) return null
        val raw = extras.getString("com.symbol.datawedge.data_string")
            ?: extras.getString("data_string")
            ?: return null
        val cleaned = raw.trim()
        if (cleaned.isEmpty()) return null

        val symbology = extras.getString("com.symbol.datawedge.label_type")?.trim()
        return HardwareScanEvent(
            rawValue = cleaned,
            format = mapVendorSymbology(symbology),
            vendor = vendor,
            symbology = symbology,
            timestampMs = nowMs,
        )
    }
}

/** Honeywell Data Collection Intent output adapter. */
class HoneywellIntentAdapter : HardwareScanAdapter {
    override val vendor: ScannerVendor = ScannerVendor.HONEYWELL
    override val supportedActions: Set<String> = setOf(
        "com.honeywell.decode.intent.action.EDIT_DATA",
        "com.honeywell.intent.action.SCAN_RESULT",
        "com.honeywell.tools.action.scan_result",
        // The same custom action as on Zebra, so one profile instruction fits both.
        "com.wmsplatform.SCAN_ACTION",
    )

    override fun extract(action: String, extras: ScanIntentExtras, nowMs: Long): HardwareScanEvent? {
        if (!supportedActions.contains(action)) return null
        val raw = firstNonBlankExtra(
            extras,
            "data",
            "SCAN_BARCODE1",
            "barcode_string",
            "com.honeywell.decode.intent.extra.DATA",
        ) ?: return null

        val symbology = firstNonBlankExtra(
            extras,
            "SCAN_BARCODE_TYPE",
            "barcode_type",
            "codeId",
            "aimId",
        )
        return HardwareScanEvent(
            rawValue = raw,
            // Honeywell names a symbology with one letter, and its case matters.
            format = symbology?.let(HONEYWELL_CODE_IDS::get) ?: mapVendorSymbology(symbology),
            vendor = vendor,
            symbology = symbology,
            timestampMs = nowMs,
        )
    }

    private companion object {
        val HONEYWELL_CODE_IDS = mapOf("s" to ScanCodeFormat.QR_CODE, "w" to ScanCodeFormat.DATA_MATRIX) +
            listOf("d", "D", "c", "E", "j", "I", "b", "i", "e").associateWith { ScanCodeFormat.BARCODE_1D }
    }
}

/** Urovo ScanManager Intent output adapter (supports string and legacy byte-array extras). */
class UrovoIntentAdapter : HardwareScanAdapter {
    override val vendor: ScannerVendor = ScannerVendor.UROVO
    override val supportedActions: Set<String> = setOf(
        "android.intent.ACTION_DECODE_DATA",
        "urovo.rcv.message",
    )

    override fun extract(action: String, extras: ScanIntentExtras, nowMs: Long): HardwareScanEvent? {
        if (!supportedActions.contains(action)) return null
        val stringData = firstNonBlankExtra(extras, "barcode_string", "data")
        val raw = stringData ?: decodeByteArrayExtra(extras) ?: return null

        val symbology = firstNonBlankExtra(extras, "barcode_type", "barcodeType")
        return HardwareScanEvent(
            rawValue = raw,
            format = mapVendorSymbology(symbology),
            vendor = vendor,
            symbology = symbology,
            timestampMs = nowMs,
        )
    }

    private fun decodeByteArrayExtra(extras: ScanIntentExtras): String? {
        val bytes = extras.getByteArray("barocode") ?: extras.getByteArray("barcode") ?: return null
        if (bytes.isEmpty()) return null
        val declaredLength = extras.getInt("length", bytes.size)
        val effectiveLength = declaredLength.coerceIn(0, bytes.size)
        if (effectiveLength == 0) return null
        return String(bytes, 0, effectiveLength, StandardCharsets.UTF_8).trim().takeIf { it.isNotEmpty() }
    }
}

/**
 * Buffers fast bursts of hardware HID keyboard-wedge keystrokes terminated by Enter/Tab,
 * discarding slow manual typing.
 */
class KeyboardWedgeBuffer(
    private val maxInterCharGapMs: Long = 120L,
    private val minBarcodeLength: Int = 3,
) {
    private val buffer = StringBuilder()
    private var lastCharAtMs: Long = 0L

    fun onChar(ch: Char, nowMs: Long) {
        if (buffer.isNotEmpty() && nowMs - lastCharAtMs > maxInterCharGapMs) {
            buffer.clear()
        }
        buffer.append(ch)
        lastCharAtMs = nowMs
    }

    fun onCommit(nowMs: Long): HardwareScanEvent? {
        val raw = buffer.toString().trim()
        val lastTimestamp = lastCharAtMs
        buffer.clear()
        lastCharAtMs = 0L

        if (raw.length < minBarcodeLength) return null
        if (nowMs - lastTimestamp > maxInterCharGapMs * 3) return null

        return HardwareScanEvent(
            rawValue = raw,
            format = ScanCodeFormat.UNKNOWN,
            vendor = ScannerVendor.KEYBOARD_WEDGE,
            symbology = "HID_WEDGE",
            timestampMs = nowMs,
        )
    }

    fun reset() {
        buffer.clear()
        lastCharAtMs = 0L
    }
}

/**
 * A wedge scanner also types its code into the focused field. Counts keys that follow each other faster
 * than a person can press them; 1 = a new run.
 */
class FastKeyRun(private val maxGapMs: Long = 60L) {
    private var lastAtMs = 0L
    private var length = 0

    fun next(atMs: Long): Int {
        length = if (length > 0 && atMs - lastAtMs in 0..maxGapMs) length + 1 else 1
        lastAtMs = atMs
        return length
    }
}

/**
 * Exported scan receivers accept broadcasts from any app. On API 34+ the sender package is known,
 * so a package outside the vendor namespaces (or this app) is rejected. An unknown sender (older
 * Android) cannot be verified and is accepted; the payload bound and debounce still apply.
 */
private val TRUSTED_SENDER_PREFIXES = listOf(
    "com.symbol.", "com.motorolasolutions.", "com.zebra.",
    "com.honeywell.", "com.intermec.", "com.ubx.", "com.urovo.",
)

fun isTrustedScanSender(senderPackage: String?, ownPackage: String): Boolean =
    senderPackage == null || senderPackage == ownPackage || TRUSTED_SENDER_PREFIXES.any { senderPackage.startsWith(it) }

/** Dispatches vendor Intent actions and suppresses duplicate scans inside debounceWindowMs. */
/** Longest accepted scan payload; real barcodes and QR tokens are far shorter. */
const val MAX_RAW_VALUE_LENGTH = 512

class HardwareScannerDispatcher(
    private val adapters: List<HardwareScanAdapter> = listOf(
        ZebraDataWedgeAdapter(),
        HoneywellIntentAdapter(),
        UrovoIntentAdapter(),
    ),
    private val debounceWindowMs: Long = 800L,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
) {
    private var lastRawValue: String? = null
    private var lastAcceptedAtMs: Long = Long.MIN_VALUE

    fun allIntentActions(): Set<String> = adapters.flatMap { it.supportedActions }.toSet()

    fun dispatchIntent(action: String?, extras: ScanIntentExtras): HardwareScanEvent? {
        if (action.isNullOrBlank()) return null
        val now = clockMs()
        val event = adapters.firstNotNullOfOrNull { adapter ->
            adapter.extract(action, extras, now)
        } ?: return null
        return acceptEvent(event)
    }

    @Synchronized
    fun acceptEvent(event: HardwareScanEvent): HardwareScanEvent? {
        val cleaned = event.rawValue.trim()
        // Broadcast senders are not authenticated, so bound the payload before it reaches the lookup.
        if (cleaned.isEmpty() || cleaned.length > MAX_RAW_VALUE_LENGTH) return null
        val now = event.timestampMs
        if (lastRawValue == cleaned && lastAcceptedAtMs != Long.MIN_VALUE &&
            // A clock set back by a time sync must not mute the scanner until it catches up.
            now - lastAcceptedAtMs in 0 until debounceWindowMs
        ) {
            return null
        }
        lastRawValue = cleaned
        lastAcceptedAtMs = now
        return if (cleaned == event.rawValue) event else event.copy(rawValue = cleaned)
    }
}

/** Identifies known industrial terminal vendors by Android Build manufacturer/model strings. */
fun detectDeviceVendor(manufacturer: String?, model: String?): ScannerVendor? {
    val combined = listOfNotNull(manufacturer, model)
        .joinToString(" ")
        .uppercase(Locale.ROOT)
    return when {
        combined.contains("ZEBRA") || combined.contains("SYMBOL") || combined.contains("MOTOROLA SOLUTIONS") ->
            ScannerVendor.ZEBRA_DATAWEDGE
        combined.contains("HONEYWELL") || combined.contains("INTERMEC") || combined.contains("DATAMAX") ->
            ScannerVendor.HONEYWELL
        combined.contains("UROVO") || combined.contains("UBX") ->
            ScannerVendor.UROVO
        else -> null
    }
}

fun vendorDisplayName(vendor: ScannerVendor?): String = when (vendor) {
    ScannerVendor.ZEBRA_DATAWEDGE -> "Zebra DataWedge"
    ScannerVendor.HONEYWELL -> "Honeywell Intent"
    ScannerVendor.UROVO -> "Urovo ScanManager"
    ScannerVendor.KEYBOARD_WEDGE -> "HID Keyboard Wedge"
    null -> "Адаптеры ТСД (Zebra / Honeywell / Urovo / HID)"
}

internal fun mapVendorSymbology(symbology: String?): ScanCodeFormat {
    val norm = symbology?.trim()?.uppercase(Locale.ROOT).orEmpty()
    if (norm.isEmpty()) return ScanCodeFormat.UNKNOWN
    return when {
        norm == "Q" || norm.contains("QRCODE") || norm.contains("QR_CODE") || norm == "QR" ->
            ScanCodeFormat.QR_CODE
        norm == "D" || norm.contains("DATAMATRIX") || norm.contains("DATA_MATRIX") ->
            ScanCodeFormat.DATA_MATRIX
        norm.contains("EAN") || norm.contains("UPC") || norm.contains("CODE128") ||
            norm.contains("CODE_128") || norm.contains("CODE39") || norm.contains("CODE_39") ||
            norm.contains("ITF") || norm.contains("CODABAR") || norm == "J" || norm == "I" ->
            ScanCodeFormat.BARCODE_1D
        else -> ScanCodeFormat.UNKNOWN
    }
}

private fun firstNonBlankExtra(extras: ScanIntentExtras, vararg keys: String): String? {
    keys.forEach { key ->
        val value = extras.getString(key)?.trim()
        if (!value.isNullOrEmpty()) return value
    }
    return null
}
