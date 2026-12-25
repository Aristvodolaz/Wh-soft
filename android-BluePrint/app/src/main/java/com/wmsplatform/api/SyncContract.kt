package com.wmsplatform.api

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject

/** One outbox operation as sent to POST /sync/push. `payloadJson` is a JSON object text. */
data class SyncOperationPayload(
    val opId: String,
    val type: String,
    val payloadJson: String,
    val occurredAt: String,
)

/** Per-operation outcome from the server ledger: APPLIED, DUPLICATE, REJECTED, IN_FLIGHT or RETRY. */
data class SyncOpResult(
    val opId: String,
    val outcome: String,
    val errorCode: String? = null,
    val errorMessage: String? = null,
)

/** One page of GET /sync/pull. `nextCursor` is "updatedAt|id" when another page exists. */
data class SyncPullPage(
    val tasks: List<WorkerTask>,
    val cursor: String,
    val nextCursor: String?,
    /** Raw JSON of the codes and stock of the worker's open tasks; only on the last page, null = keep the saved copy. */
    val taskData: String? = null,
)

/** Transport for the offline sync engine; kept apart from WmsApi so existing fakes stay valid. */
interface SyncApi {
    fun push(
        baseUrl: String,
        accessToken: String,
        deviceId: String,
        operations: List<SyncOperationPayload>,
    ): List<SyncOpResult>

    /** [since] null means a full snapshot of active tasks; [until] pins the snapshot time. */
    fun pull(
        baseUrl: String,
        accessToken: String,
        since: String?,
        until: String?,
        nextCursor: String?,
        taskDataHash: String?,
    ): SyncPullPage
}

private val syncJson = Json { ignoreUnknownKeys = true }

fun syncPushRequestJson(deviceId: String, operations: List<SyncOperationPayload>): String {
    val body = buildJsonObject {
        put("deviceId", deviceId)
        putJsonArray("operations") {
            operations.forEach { op ->
                add(
                    buildJsonObject {
                        put("opId", op.opId)
                        put("type", op.type)
                        put("payload", syncJson.parseToJsonElement(op.payloadJson))
                        put("occurredAt", op.occurredAt)
                    },
                )
            }
        }
    }
    return body.toString()
}

fun parseSyncPush(body: String): List<SyncOpResult> {
    val root = syncJson.parseToJsonElement(body).jsonObject
    val data = root["data"]?.jsonObject ?: root
    val results = data["results"] as? JsonArray ?: throw ApiException("В ответе синхронизации нет результатов")
    return results.mapNotNull { element ->
        val row = element as? JsonObject ?: return@mapNotNull null
        val error = row["error"] as? JsonObject
        SyncOpResult(
            opId = row.string("opId"),
            outcome = row.string("outcome"),
            errorCode = error?.optionalString("code"),
            errorMessage = error?.optionalString("message"),
        )
    }
}

fun syncPullPath(since: String?, until: String?, nextCursor: String?, taskDataHash: String? = null): String {
    val params = buildList {
        if (since != null) add("since" to since)
        if (until != null) add("until" to until)
        // Full snapshot pages must keep the active-task filter; delta pages must not.
        if (since == null) add("snapshot" to "true")
        if (nextCursor != null) {
            val parts = nextCursor.split("|", limit = 2)
            if (parts.size == 2) {
                add("afterUpdatedAt" to parts[0])
                add("afterId" to parts[1])
            }
        }
        if (taskDataHash != null) add("taskDataHash" to taskDataHash)
        add("limit" to "200")
    }
    val query = params.joinToString("&") { (k, v) -> "$k=${java.net.URLEncoder.encode(v, "UTF-8")}" }
    return "sync/pull?$query"
}

fun parseSyncPull(body: String): SyncPullPage {
    val root = syncJson.parseToJsonElement(body).jsonObject
    val data = root["data"]?.jsonObject ?: root
    val rows = data["tasks"] as? JsonArray ?: JsonArray(emptyList())
    return SyncPullPage(
        tasks = rows.mapNotNull { (it as? JsonObject)?.let(::parseWorkerTask) },
        cursor = data.string("cursor"),
        nextCursor = data.optionalString("nextCursor"),
        taskData = (data["taskData"] as? JsonObject)?.toString(),
    )
}

private val TASK_DATA_HASH = Regex("^\\{\"hash\":\"([0-9a-f]{32})\"")

/** The server puts the hash first, so a copy of a megabyte is not parsed on every pull. */
fun taskDataHash(taskData: String?): String? = taskData?.let { TASK_DATA_HASH.find(it.take(64))?.groupValues?.get(1) }

/** Local cache encoding of a task; the same keys as the server task row. */
fun workerTaskToJson(task: WorkerTask): String {
    val obj = buildJsonObject {
        put("id", task.id)
        put("title", task.title)
        put("type", task.type)
        put("status", task.status)
        put("priority", task.priority)
        task.description?.let { put("description", it) }
        task.quantity?.let { put("quantity", it) }
        put("warehouseId", task.warehouseId)
        task.orderId?.let { put("orderId", it) }
        task.fromCellId?.let { put("fromCellId", it) }
        task.toCellId?.let { put("toCellId", it) }
        task.productId?.let { put("productId", it) }
        task.dueAt?.let { put("dueAt", it) }
        task.startedAt?.let { put("startedAt", it) }
        task.completedAt?.let { put("completedAt", it) }
        task.notes?.let { put("notes", it) }
        putJsonObject("metadata") {
            task.metadata.forEach { (k, v) -> put(k, JsonPrimitive(v)) }
        }
    }
    return obj.toString()
}

fun workerTaskFromJson(text: String): WorkerTask =
    parseWorkerTask(syncJson.parseToJsonElement(text).jsonObject)
