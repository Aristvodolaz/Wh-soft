package com.wmsplatform.api

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import com.wmsplatform.BuildConfig
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Locale

/** Per-build default: emulator alias in debug, empty in release (entered by the user). */
val DEFAULT_API_BASE_URL: String = BuildConfig.DEFAULT_API_BASE_URL

data class TokenPayload(
    val accessToken: String,
    val refreshToken: String,
    val role: String,
    val expiresIn: Int,
)

data class WorkerTask(
    val id: String,
    val title: String,
    val type: String,
    val status: String,
    val priority: String,
    val description: String?,
    val quantity: Double?,
    val warehouseId: String = "",
    val orderId: String? = null,
    val fromCellId: String? = null,
    val toCellId: String? = null,
    val productId: String? = null,
    val dueAt: String? = null,
    val startedAt: String? = null,
    val completedAt: String? = null,
    val notes: String? = null,
    val metadata: Map<String, String> = emptyMap(),
)

data class TaskPage(
    val items: List<WorkerTask>,
    val nextCursor: String?,
)

data class ScannedProduct(
    val id: String,
    val sku: String,
    val name: String,
    val barcode: String?,
    val unit: String,
)

data class ScannedStockItem(
    val id: String,
    val productId: String,
    val productSku: String?,
    val productName: String?,
    val cellId: String?,
    val cellCode: String?,
    val quantity: Double,
    val reservedQuantity: Double,
    val availableQuantity: Double,
    val lotNumber: String?,
    val serialNumber: String?,
    val expiryDate: String?,
)

data class ServerScanResult(
    val matchType: String,
    val product: ScannedProduct?,
    val cellCode: String?,
    val zoneCode: String?,
    val inventoryItems: List<ScannedStockItem>,
    /** Cell id for CELL matches; receive and put-away completions need it. */
    val cellId: String? = null,
    /** Resolved on the device from the saved task data, not by the server. */
    val offline: Boolean = false,
)

class ApiException(
    message: String,
    val statusCode: Int? = null,
) : Exception(message)

/** The worker reads Russian, so a text without Cyrillic is a technical one and gives way to [fallback]. */
internal fun textForWorker(text: String?, fallback: String): String =
    text?.takeIf { it.any { ch -> ch in 'А'..'я' } } ?: fallback

private val json = Json { ignoreUnknownKeys = true }
private val PIN_REGEX = Regex("^\\d{4,6}$")

/** Validates numeric worker PIN (4-6 digits, as the server takes). Returns a Russian error message or null when valid. */
fun validatePin(pin: String): String? {
    val trimmed = pin.trim()
    if (trimmed.isEmpty()) return "Введите PIN-код"
    if (trimmed.length < 4) return "PIN-код должен содержать минимум 4 цифры"
    if (trimmed.length > 6) return "PIN-код должен содержать не более 6 цифр"
    if (!PIN_REGEX.matches(trimmed)) return "PIN-код должен содержать только цифры"
    return null
}

/** Builds the POST /auth/login body: email, password, tenantSlug. Email is trimmed and lowercased, as the API does. */
fun loginRequestJson(email: String, password: String, tenantSlug: String): String {
    val body = buildJsonObject {
        put("email", email.trim().lowercase(Locale.ROOT))
        put("password", password)
        put("tenantSlug", tenantSlug.trim())
    }
    return body.toString()
}

/**
 * Builds the POST /auth/mobile-pin body: email, pin, tenantSlug.
 * Validates local constraints matching MobilePinLoginDto before hitting the network.
 */
fun pinLoginRequestJson(email: String, pin: String, tenantSlug: String): String {
    val normalizedTenant = tenantSlug.trim()
    if (normalizedTenant.isEmpty()) {
        throw ApiException("Укажите организацию")
    }
    val normalizedEmail = email.trim().lowercase(Locale.ROOT)
    if (normalizedEmail.isEmpty() || !normalizedEmail.contains("@")) {
        throw ApiException("Укажите корректный email работника")
    }
    val pinError = validatePin(pin)
    if (pinError != null) {
        throw ApiException(pinError)
    }
    val body = buildJsonObject {
        put("email", normalizedEmail)
        put("pin", pin.trim())
        put("tenantSlug", normalizedTenant)
    }
    return body.toString()
}

/** Builds GET /tasks/my URL with optional cursor, limit and search query parameters. */
fun myTasksUrl(
    baseUrl: String,
    cursor: String? = null,
    limit: Int? = null,
    search: String? = null,
): String {
    val params = buildList {
        cursor?.trim()?.takeIf { it.isNotEmpty() }?.let {
            add("cursor=${encodeQueryParam(it)}")
        }
        limit?.takeIf { it > 0 }?.let {
            add("limit=$it")
        }
        search?.trim()?.takeIf { it.isNotEmpty() }?.let {
            add("search=${encodeQueryParam(it)}")
        }
    }
    val base = apiUrl(baseUrl, "tasks/my")
    return if (params.isEmpty()) base else "$base?${params.joinToString("&")}"
}

/** Builds POST /tasks/:id/complete body matching CompleteTaskDto ({} or { notes }). */
fun completeTaskRequestJson(notes: String?): String {
    val trimmed = notes?.trim().orEmpty()
    if (trimmed.isEmpty()) return "{}"
    return buildJsonObject {
        put("notes", trimmed)
    }.toString()
}

/** Builds POST /tasks/:id/fail body matching CompleteTaskDto ({ notes }). Requires a non-empty reason. */
fun failTaskRequestJson(reason: String): String {
    val trimmed = reason.trim()
    if (trimmed.isEmpty()) {
        throw ApiException("Укажите причину ошибки задания")
    }
    return buildJsonObject {
        put("notes", trimmed)
    }.toString()
}

/** Reads the wrapped GET /tasks/my page: { success, data: { items, nextCursor } }. */
fun mapTaskPage(body: String): TaskPage {
    val root = json.parseToJsonElement(body).jsonObject
    val page = root["data"]?.jsonObject
        ?: throw ApiException("В ответе нет списка задач")
    val items = page["items"]?.jsonArray?.mapNotNull { element ->
        val row = element as? JsonObject ?: return@mapNotNull null
        parseWorkerTask(row)
    } ?: emptyList()
    return TaskPage(items = items, nextCursor = page.optionalString("nextCursor"))
}

/** Builds GET /inventory/scan?barcode=...&warehouseId=... URL with encoded parameters. */
fun scanInventoryUrl(baseUrl: String, barcode: String, warehouseId: String): String {
    val cleanBarcode = barcode.trim()
    if (cleanBarcode.isEmpty()) {
        throw ApiException("Пустой штрихкод или код ячейки")
    }
    val cleanWarehouseId = warehouseId.trim()
    if (cleanWarehouseId.isEmpty()) {
        throw ApiException("Не указан склад задания для сканирования")
    }
    return "${apiUrl(baseUrl, "inventory/scan")}?barcode=${encodeQueryParam(cleanBarcode)}&warehouseId=${encodeQueryParam(cleanWarehouseId)}"
}

/** Reads wrapped GET /inventory/scan response: { success, data: ScanResultDto }. */
fun mapScanResult(body: String): ServerScanResult {
    val root = json.parseToJsonElement(body).jsonObject
    val data = root["data"]?.jsonObject
        ?: throw ApiException("В ответе нет результата сканирования")

    val matchType = data.string("matchType")
    if (matchType.isBlank()) {
        throw ApiException("В ответе отсутствует тип совпадения (matchType)")
    }

    val productObj = data["product"] as? JsonObject
    val product = productObj?.let { row ->
        ScannedProduct(
            id = row.string("id"),
            sku = row.string("sku"),
            name = row.string("name"),
            barcode = row.optionalString("barcode"),
            unit = row.string("unit"),
        )
    }

    val inventoryItems = data["inventoryItems"]?.jsonArray?.mapNotNull { element ->
        val row = element as? JsonObject ?: return@mapNotNull null
        val nestedProduct = row["product"] as? JsonObject
        val nestedCell = row["cell"] as? JsonObject
        ScannedStockItem(
            id = row.string("id"),
            productId = row.string("productId"),
            productSku = nestedProduct?.optionalString("sku"),
            productName = nestedProduct?.optionalString("name"),
            cellId = row.optionalString("cellId"),
            cellCode = nestedCell?.optionalString("code"),
            quantity = row.optionalDouble("quantity") ?: 0.0,
            reservedQuantity = row.optionalDouble("reservedQuantity") ?: 0.0,
            availableQuantity = row.optionalDouble("availableQuantity") ?: 0.0,
            lotNumber = row.optionalString("lotNumber"),
            serialNumber = row.optionalString("serialNumber"),
            expiryDate = row.optionalString("expiryDate"),
        )
    } ?: emptyList()

    return ServerScanResult(
        matchType = matchType,
        product = product,
        cellCode = data.optionalString("cellCode"),
        zoneCode = data.optionalString("zoneCode"),
        inventoryItems = inventoryItems,
        cellId = data.optionalString("cellId"),
    )
}

fun mapMyWarehouses(body: String): List<String> {
    val root = json.parseToJsonElement(body).jsonObject
    val data = root["data"] as? JsonObject ?: root
    return (data["read_warehouses"] as? JsonArray).orEmpty().map { it.jsonPrimitive.content }
}

/** Builds POST /tasks/auto-assign URL: the next free task of the warehouse, optionally of one [type]. */
fun autoAssignUrl(baseUrl: String, warehouseId: String, type: String?): String =
    "${apiUrl(baseUrl, "tasks/auto-assign")}?warehouseId=${encodeQueryParam(warehouseId)}" +
        type?.let { "&type=${encodeQueryParam(it)}" }.orEmpty()

/** Reads a single task from wrapped { success, data: { ... } }. */
fun mapTask(body: String): WorkerTask {
    val root = json.parseToJsonElement(body).jsonObject
    val row = root["data"]?.jsonObject
        ?: throw ApiException("В ответе нет данных задания")
    return parseWorkerTask(row)
}

internal fun parseWorkerTask(row: JsonObject): WorkerTask {
    val rawMetadata = row["metadata"] as? JsonObject
    val metadata = buildMap {
        // The loading scheme stays as text, which also survives the local cache. A value of a wrong shape is kept too:
        // without it the screen could not tell a damaged scheme from a load that has none.
        rawMetadata?.get("loadingPlan")?.takeIf { it !is JsonNull }?.let { put("loadingPlan", it.toString()) }
        rawMetadata?.forEach { (key, value) ->
            val primitive = value as? JsonPrimitive ?: return@forEach
            if (primitive is JsonNull) return@forEach
            primitive.contentOrNull?.takeIf { it.isNotBlank() }?.let { put(key, it) }
        }
    }
    return WorkerTask(
        id = row.string("id"),
        title = row.string("title"),
        type = row.string("type"),
        status = row.string("status"),
        priority = row.string("priority"),
        description = row.optionalString("description"),
        quantity = row.optionalDouble("quantity"),
        warehouseId = row.string("warehouseId"),
        orderId = row.optionalString("orderId"),
        fromCellId = row.optionalString("fromCellId"),
        toCellId = row.optionalString("toCellId"),
        productId = row.optionalString("productId"),
        dueAt = row.optionalString("dueAt"),
        startedAt = row.optionalString("startedAt"),
        completedAt = row.optionalString("completedAt"),
        notes = row.optionalString("notes"),
        metadata = metadata,
    )
}

private fun encodeQueryParam(value: String): String =
    URLEncoder.encode(value, StandardCharsets.UTF_8.name())

/** Reads accessToken from the wrapped login response. */
fun parseToken(body: String): TokenPayload {
    val root = json.parseToJsonElement(body).jsonObject
    val data = root["data"]?.jsonObject
        ?: throw ApiException(apiErrorMessage(body, "В ответе нет токена"))
    val accessToken = data.optionalString("accessToken")
        ?: throw ApiException("В ответе нет accessToken")
    return TokenPayload(
        accessToken = accessToken,
        refreshToken = data.optionalString("refreshToken").orEmpty(),
        role = data.optionalString("role").orEmpty(),
        expiresIn = data.optionalInt("expiresIn") ?: 0,
    )
}

/** Turns an API error JSON message (string or array) into one line of text. */
fun apiErrorMessage(body: String, fallback: String): String {
    return try {
        val message = json.parseToJsonElement(body).jsonObject["message"] ?: return fallback
        when (message) {
            is JsonArray -> message.mapNotNull { it.jsonPrimitive.contentOrNull }
                .filter { it.isNotBlank() }
                .joinToString("; ")
                .ifBlank { fallback }
            is JsonPrimitive -> message.contentOrNull?.takeIf { it.isNotBlank() } ?: fallback
            else -> fallback
        }
    } catch (_: Exception) {
        fallback
    }
}

/** Drops a trailing slash so path joins stay single. */
fun normalizeBaseUrl(raw: String): String {
    val trimmed = raw.trim().trimEnd('/')
    if (!trimmed.startsWith("http://") && !trimmed.startsWith("https://")) {
        throw ApiException("Адрес API должен начинаться с http:// или https://")
    }
    if (!BuildConfig.DEBUG && trimmed.startsWith("http://")) {
        throw ApiException("В релизной сборке адрес API должен использовать https://")
    }
    if (trimmed.toHttpUrlOrNull() == null) throw ApiException("Проверьте адрес сервера: он записан с ошибкой")
    return trimmed
}

/** Joins the configured base URL with an API path such as auth/login. */
fun apiUrl(baseUrl: String, path: String): String {
    return normalizeBaseUrl(baseUrl) + "/" + path.trimStart('/')
}

internal fun JsonObject.string(key: String): String = optionalString(key).orEmpty()

internal fun JsonObject.optionalString(key: String): String? {
    val value = this[key] ?: return null
    if (value is JsonNull) return null
    return value.jsonPrimitive.contentOrNull
}

internal fun JsonObject.optionalDouble(key: String): Double? {
    val value = this[key] ?: return null
    if (value !is JsonPrimitive || value is JsonNull) return null
    return value.doubleOrNull
}

private fun JsonObject.optionalInt(key: String): Int? {
    val value = this[key] ?: return null
    if (value !is JsonPrimitive || value is JsonNull) return null
    return value.content.toIntOrNull()
}
