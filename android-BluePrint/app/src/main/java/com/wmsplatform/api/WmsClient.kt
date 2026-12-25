package com.wmsplatform.api

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/** HTTP contract for the WMS backend API used by mobile sessions and tasks. */
interface WmsApi {
    fun login(baseUrl: String, email: String, password: String, tenantSlug: String): TokenPayload
    fun loginWithPin(baseUrl: String, email: String, pin: String, tenantSlug: String): TokenPayload
    fun refresh(baseUrl: String, refreshToken: String): TokenPayload
    fun logout(baseUrl: String, accessToken: String)
    fun myTasks(
        baseUrl: String,
        accessToken: String,
        cursor: String? = null,
        limit: Int? = null,
        search: String? = null,
    ): TaskPage
    fun getTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask
    fun claimTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask
    fun startTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask
    fun completeTask(baseUrl: String, accessToken: String, taskId: String, notes: String? = null): WorkerTask
    fun failTask(baseUrl: String, accessToken: String, taskId: String, reason: String): WorkerTask
    fun scanInventory(baseUrl: String, accessToken: String, barcode: String, warehouseId: String): ServerScanResult
}

/** Calls the existing auth and tasks routes. It does not follow a different contract. */
class WmsClient(
    private val http: OkHttpClient = OkHttpClient.Builder()
        .callTimeout(20, TimeUnit.SECONDS)
        .build(),
) : WmsApi, SyncApi {
    /** POST /auth/login with tenant slug, email and password. Returns the token pair. */
    override fun login(baseUrl: String, email: String, password: String, tenantSlug: String): TokenPayload {
        val payload = loginRequestJson(email, password, tenantSlug)
        val request = Request.Builder()
            .url(apiUrl(baseUrl, "auth/login"))
            .post(payload.toRequestBody(JSON))
            .build()
        val body = execute(request, "Вход не выполнен")
        return parseToken(body)
    }

    /** POST /auth/mobile-pin with tenant slug, worker email and 4-8 digit PIN. Returns the token pair. */
    override fun loginWithPin(baseUrl: String, email: String, pin: String, tenantSlug: String): TokenPayload {
        val payload = pinLoginRequestJson(email, pin, tenantSlug)
        val request = Request.Builder()
            .url(apiUrl(baseUrl, "auth/mobile-pin"))
            .post(payload.toRequestBody(JSON))
            .build()
        val body = execute(request, "Вход по PIN не выполнен")
        return parseToken(body)
    }

    /** POST /auth/refresh using the current refresh token in Authorization: Bearer. */
    override fun refresh(baseUrl: String, refreshToken: String): TokenPayload {
        val request = Request.Builder()
            .url(apiUrl(baseUrl, "auth/refresh"))
            .header("Authorization", "Bearer $refreshToken")
            .post("{}".toRequestBody(JSON))
            .build()
        val body = execute(request, "Не удалось обновить сессию")
        return parseToken(body)
    }

    /** POST /auth/logout to revoke the current session on the server. */
    override fun logout(baseUrl: String, accessToken: String) {
        val request = Request.Builder()
            .url(apiUrl(baseUrl, "auth/logout"))
            .header("Authorization", "Bearer $accessToken")
            .post("{}".toRequestBody(JSON))
            .build()
        execute(request, "Не удалось завершить сессию")
    }

    /** GET /tasks/my with the access token. Returns a cursor-paginated page of the worker's tasks. */
    override fun myTasks(
        baseUrl: String,
        accessToken: String,
        cursor: String?,
        limit: Int?,
        search: String?,
    ): TaskPage {
        val request = Request.Builder()
            .url(myTasksUrl(baseUrl, cursor, limit, search))
            .header("Authorization", "Bearer $accessToken")
            .get()
            .build()
        return mapTaskPage(execute(request, "Не удалось загрузить задачи"))
    }

    /** GET /tasks/:taskId — returns the up-to-date server state of one task. */
    override fun getTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask {
        val request = Request.Builder()
            .url(apiUrl(baseUrl, "tasks/${taskId.trim()}"))
            .header("Authorization", "Bearer $accessToken")
            .get()
            .build()
        return mapTask(execute(request, "Не удалось загрузить задание"))
    }

    /** POST /tasks/:taskId/claim — PENDING → ASSIGNED. */
    override fun claimTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask {
        val request = Request.Builder()
            .url(apiUrl(baseUrl, "tasks/${taskId.trim()}/claim"))
            .header("Authorization", "Bearer $accessToken")
            .post("{}".toRequestBody(JSON))
            .build()
        return mapTask(execute(request, "Не удалось забронировать задание"))
    }

    /** POST /tasks/:taskId/start — ASSIGNED → IN_PROGRESS. */
    override fun startTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask {
        val request = Request.Builder()
            .url(apiUrl(baseUrl, "tasks/${taskId.trim()}/start"))
            .header("Authorization", "Bearer $accessToken")
            .post("{}".toRequestBody(JSON))
            .build()
        return mapTask(execute(request, "Не удалось начать задание"))
    }

    /** POST /tasks/:taskId/complete — IN_PROGRESS → COMPLETED. */
    override fun completeTask(
        baseUrl: String,
        accessToken: String,
        taskId: String,
        notes: String?,
    ): WorkerTask {
        val payload = completeTaskRequestJson(notes)
        val request = Request.Builder()
            .url(apiUrl(baseUrl, "tasks/${taskId.trim()}/complete"))
            .header("Authorization", "Bearer $accessToken")
            .post(payload.toRequestBody(JSON))
            .build()
        return mapTask(execute(request, "Не удалось завершить задание"))
    }

    /** POST /tasks/:taskId/fail — IN_PROGRESS → FAILED with failure reason in notes. */
    override fun failTask(
        baseUrl: String,
        accessToken: String,
        taskId: String,
        reason: String,
    ): WorkerTask {
        val payload = failTaskRequestJson(reason)
        val request = Request.Builder()
            .url(apiUrl(baseUrl, "tasks/${taskId.trim()}/fail"))
            .header("Authorization", "Bearer $accessToken")
            .post(payload.toRequestBody(JSON))
            .build()
        return mapTask(execute(request, "Не удалось зафиксировать ошибку задания"))
    }

    /** GET /inventory/scan?barcode=...&warehouseId=... — resolves product or cell barcode. */
    override fun scanInventory(
        baseUrl: String,
        accessToken: String,
        barcode: String,
        warehouseId: String,
    ): ServerScanResult {
        val request = Request.Builder()
            .url(scanInventoryUrl(baseUrl, barcode, warehouseId))
            .header("Authorization", "Bearer $accessToken")
            .get()
            .build()
        return mapScanResult(execute(request, "Штрихкод не найден"))
    }

    /** POST /sync/push — applies queued operations in order; the server dedupes by opId. */
    override fun push(
        baseUrl: String,
        accessToken: String,
        deviceId: String,
        operations: List<SyncOperationPayload>,
    ): List<SyncOpResult> {
        val request = Request.Builder()
            .url(apiUrl(baseUrl, "sync/push"))
            .header("Authorization", "Bearer $accessToken")
            .post(syncPushRequestJson(deviceId, operations).toRequestBody(JSON))
            .build()
        return parseSyncPush(execute(request, "Синхронизация не выполнена"))
    }

    /** GET /sync/pull — one page of the worker's tasks; follow [SyncPullPage.nextCursor]. */
    override fun pull(
        baseUrl: String,
        accessToken: String,
        since: String?,
        until: String?,
        nextCursor: String?,
        taskDataHash: String?,
    ): SyncPullPage {
        val request = Request.Builder()
            .url(apiUrl(baseUrl, syncPullPath(since, until, nextCursor, taskDataHash)))
            .header("Authorization", "Bearer $accessToken")
            .get()
            .build()
        return parseSyncPull(execute(request, "Не удалось загрузить задачи"))
    }

    private fun execute(request: Request, fallback: String): String {
        http.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                throw ApiException(
                    message = apiErrorMessage(text, "$fallback (${response.code})"),
                    statusCode = response.code,
                )
            }
            return text
        }
    }

    private companion object {
        val JSON = "application/json; charset=utf-8".toMediaType()
    }
}
