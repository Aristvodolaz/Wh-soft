package com.wmsplatform.data

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.DEFAULT_API_BASE_URL
import com.wmsplatform.api.TaskPage
import com.wmsplatform.api.TokenPayload
import com.wmsplatform.api.WmsApi
import com.wmsplatform.api.WorkerTask
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private class WorkflowMemoryStorage : SessionStorage {
    var currentSession: AuthSession? = AuthSession(
        baseUrl = DEFAULT_API_BASE_URL,
        tenantSlug = "blueprint-log",
        email = "stepan.worker@blueprint.com",
        accessToken = "acc-1",
        refreshToken = "ref-1",
        role = "WORKER",
        expiresAtEpochMs = 10_000_000L,
    )

    override fun baseUrl(): String = currentSession?.baseUrl ?: DEFAULT_API_BASE_URL
    override fun lastTenantSlug(): String = "blueprint-log"
    override fun lastEmail(): String = "stepan.worker@blueprint.com"
    override fun loadSession(): AuthSession? = currentSession
    override fun saveSession(session: AuthSession) {
        currentSession = session
    }

    override fun clearSession() {
        currentSession = null
    }
}

private class WorkflowFakeApi : WmsApi {
    var tasksById = mutableMapOf(
        "t-1" to WorkerTask(
            id = "t-1",
            title = "Отбор SO-100",
            type = "PICK",
            status = "ASSIGNED",
            priority = "URGENT",
            description = "Зона A",
            quantity = 5.0,
            fromCellId = "cell-a1",
            productId = "sku-1",
        ),
        "t-2" to WorkerTask(
            id = "t-2",
            title = "Приёмка PO-200",
            type = "RECEIVE",
            status = "PENDING",
            priority = "NORMAL",
            description = null,
            quantity = 10.0,
        ),
    )

    var requireRefreshedTokenForStart = false
    var revokeOnRefresh = false
    var failCalls = 0

    override fun login(baseUrl: String, email: String, password: String, tenantSlug: String): TokenPayload =
        TokenPayload("acc-1", "ref-1", "WORKER", 3600)

    override fun loginWithPin(baseUrl: String, email: String, pin: String, tenantSlug: String): TokenPayload =
        TokenPayload("acc-1", "ref-1", "WORKER", 3600)

    override fun refresh(baseUrl: String, refreshToken: String): TokenPayload {
        if (revokeOnRefresh) {
            throw ApiException("Session is no longer valid", statusCode = 401)
        }
        return TokenPayload("acc-2", "ref-2", "WORKER", 3600)
    }

    override fun logout(baseUrl: String, accessToken: String) = Unit

    override fun myTasks(
        baseUrl: String,
        accessToken: String,
        cursor: String?,
        limit: Int?,
        search: String?,
    ): TaskPage = TaskPage(tasksById.values.toList(), nextCursor = null)

    override fun getTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask =
        tasksById.getValue(taskId)

    override fun claimTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask {
        val updated = tasksById.getValue(taskId).copy(status = "ASSIGNED")
        tasksById[taskId] = updated
        return updated
    }

    override fun autoAssign(baseUrl: String, accessToken: String, warehouseId: String, type: String?): WorkerTask =
        throw UnsupportedOperationException()

    override fun startTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask {
        if (requireRefreshedTokenForStart && accessToken == "acc-1") {
            throw ApiException("Expired access token", statusCode = 401)
        }
        val updated = tasksById.getValue(taskId).copy(status = "IN_PROGRESS", startedAt = "2026-12-14T10:00:00Z")
        tasksById[taskId] = updated
        return updated
    }

    override fun completeTask(
        baseUrl: String,
        accessToken: String,
        taskId: String,
        notes: String?,
    ): WorkerTask {
        val updated = tasksById.getValue(taskId).copy(
            status = "COMPLETED",
            completedAt = "2026-12-14T10:05:00Z",
            notes = notes,
        )
        tasksById[taskId] = updated
        return updated
    }

    override fun failTask(baseUrl: String, accessToken: String, taskId: String, reason: String): WorkerTask {
        failCalls += 1
        val updated = tasksById.getValue(taskId).copy(status = "FAILED", notes = reason)
        tasksById[taskId] = updated
        return updated
    }

    override fun scanInventory(
        baseUrl: String,
        accessToken: String,
        barcode: String,
        warehouseId: String,
    ) = com.wmsplatform.api.ServerScanResult("PRODUCT", null, null, null, emptyList())
}

class TaskWorkflowControllerTest {
    @Test
    fun stepByStepLoadStartAndCompleteRefreshesSessionOn401() = runBlocking {
        val storage = WorkflowMemoryStorage()
        val api = WorkflowFakeApi().apply { requireRefreshedTokenForStart = true }
        val sessionManager = SessionManager(api, storage, clockMs = { 1_000L })
        val controller = TaskWorkflowController(api, sessionManager)

        val page = controller.loadMyTasks()
        assertEquals(2, page.items.size)

        val started = controller.startTask("t-1")
        assertEquals("IN_PROGRESS", started.status)
        assertEquals("acc-2", storage.loadSession()?.accessToken)

        val completed = controller.completeTask("t-1", "Проверено сканером")
        assertEquals("COMPLETED", completed.status)
        assertEquals("Проверено сканером", completed.notes)
    }

    @Test
    fun claimAndFailReportTransitionStatusesAndRejectEmptyFailureReason() = runBlocking {
        val storage = WorkflowMemoryStorage()
        val api = WorkflowFakeApi()
        val sessionManager = SessionManager(api, storage, clockMs = { 1_000L })
        val controller = TaskWorkflowController(api, sessionManager)

        val claimed = controller.claimTask("t-2")
        assertEquals("ASSIGNED", claimed.status)

        controller.startTask("t-2")

        var blankError: ApiException? = null
        try {
            controller.failTask("t-2", "   ")
        } catch (err: ApiException) {
            blankError = err
        }
        assertNotNull(blankError)
        assertEquals(0, api.failCalls)

        val failed = controller.failTask("t-2", "Недостача количества")
        assertEquals("FAILED", failed.status)
        assertEquals("Недостача количества", failed.notes)
        assertEquals(1, api.failCalls)
    }

    @Test
    fun revokedSessionDuringTaskActionClearsStorageAndThrowsSessionExpired() = runBlocking {
        val storage = WorkflowMemoryStorage()
        val api = WorkflowFakeApi().apply {
            requireRefreshedTokenForStart = true
            revokeOnRefresh = true
        }
        val sessionManager = SessionManager(api, storage, clockMs = { 1_000L })
        val controller = TaskWorkflowController(api, sessionManager)

        var expired: SessionExpiredException? = null
        try {
            controller.startTask("t-1")
        } catch (err: SessionExpiredException) {
            expired = err
        }

        assertNotNull(expired)
        assertNull(storage.loadSession())
    }

    @Test
    fun buildStepsAndApplyTaskUpdateHandleAllTaskTypes() {
        val pickSteps = buildTaskSteps(
            WorkerTask("1", "Pick", "PICK", "IN_PROGRESS", "HIGH", null, 3.0, fromCellId = "A-1", productId = "P-1"),
        )
        assertEquals(3, pickSteps.size)
        assertTrue(pickSteps.any { it.detail?.contains("A-1") == true })

        val putawaySteps = buildTaskSteps(
            WorkerTask("2", "Putaway", "PUT_AWAY", "IN_PROGRESS", "NORMAL", null, 8.0, toCellId = "B-2"),
        )
        assertEquals(3, putawaySteps.size)
        assertTrue(putawaySteps.any { it.detail?.contains("B-2") == true })

        val countSteps = buildTaskSteps(
            WorkerTask("3", "Count", "COUNT", "IN_PROGRESS", "LOW", null, 20.0),
        )
        assertEquals(2, countSteps.size)

        val original = listOf(
            WorkerTask("t-1", "Old", "PICK", "ASSIGNED", "NORMAL", null, 1.0),
            WorkerTask("t-2", "Other", "PACK", "ASSIGNED", "NORMAL", null, 2.0),
        )
        val updatedList = applyTaskUpdate(
            original,
            WorkerTask("t-1", "Old", "PICK", "IN_PROGRESS", "NORMAL", null, 1.0),
        )
        assertEquals(2, updatedList.size)
        assertEquals("IN_PROGRESS", updatedList.first().status)
    }
}
