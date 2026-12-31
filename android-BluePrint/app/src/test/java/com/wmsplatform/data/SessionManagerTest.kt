package com.wmsplatform.data

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.DEFAULT_API_BASE_URL
import com.wmsplatform.api.TaskPage
import com.wmsplatform.api.TokenPayload
import com.wmsplatform.api.WmsApi
import com.wmsplatform.api.WorkerTask
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException

private class InMemorySessionStorage(
    private var baseUrlValue: String = DEFAULT_API_BASE_URL,
) : SessionStorage {
    private var tenantValue = ""
    private var emailValue = ""
    private var session: AuthSession? = null

    override fun baseUrl(): String = baseUrlValue
    override fun lastTenantSlug(): String = tenantValue
    override fun lastEmail(): String = emailValue
    override fun loadSession(): AuthSession? = session

    override fun saveSession(session: AuthSession) {
        baseUrlValue = session.baseUrl
        tenantValue = session.tenantSlug
        emailValue = session.email
        this.session = session
    }

    override fun clearSession() {
        session = null
    }
}

private class FakeWmsApi : WmsApi {
    var pinHandler: (String, String, String, String) -> TokenPayload = { _, _, _, _ ->
        TokenPayload("acc-1", "ref-1", "WORKER", 3600)
    }
    var loginHandler: (String, String, String, String) -> TokenPayload = { _, _, _, _ ->
        TokenPayload("acc-1", "ref-1", "MANAGER", 3600)
    }
    var refreshHandler: (String, String) -> TokenPayload = { _, _ ->
        TokenPayload("acc-2", "ref-2", "WORKER", 3600)
    }
    var logoutHandler: (String, String) -> Unit = { _, _ -> }
    var tasksHandler: (String, String) -> TaskPage = { _, _ -> TaskPage(emptyList(), null) }

    var refreshCalls = 0
    val logoutTokens = mutableListOf<String>()

    override fun login(baseUrl: String, email: String, password: String, tenantSlug: String): TokenPayload =
        loginHandler(baseUrl, email, password, tenantSlug)

    override fun loginWithPin(baseUrl: String, email: String, pin: String, tenantSlug: String): TokenPayload =
        pinHandler(baseUrl, email, pin, tenantSlug)

    override fun refresh(baseUrl: String, refreshToken: String): TokenPayload {
        refreshCalls += 1
        return refreshHandler(baseUrl, refreshToken)
    }

    override fun logout(baseUrl: String, accessToken: String) {
        logoutTokens += accessToken
        logoutHandler(baseUrl, accessToken)
    }

    override fun myTasks(
        baseUrl: String,
        accessToken: String,
        cursor: String?,
        limit: Int?,
        search: String?,
    ): TaskPage = tasksHandler(baseUrl, accessToken)

    override fun getTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask =
        WorkerTask(taskId, "Task", "PICK", "ASSIGNED", "NORMAL", null, null)

    override fun claimTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask =
        WorkerTask(taskId, "Task", "PICK", "ASSIGNED", "NORMAL", null, null)

    override fun autoAssign(baseUrl: String, accessToken: String, warehouseId: String, type: String?): WorkerTask =
        throw UnsupportedOperationException()

    override fun startTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask =
        WorkerTask(taskId, "Task", "PICK", "IN_PROGRESS", "NORMAL", null, null)

    override fun completeTask(
        baseUrl: String,
        accessToken: String,
        taskId: String,
        notes: String?,
    ): WorkerTask = WorkerTask(taskId, "Task", "PICK", "COMPLETED", "NORMAL", null, null, notes = notes)

    override fun failTask(baseUrl: String, accessToken: String, taskId: String, reason: String): WorkerTask =
        WorkerTask(taskId, "Task", "PICK", "FAILED", "NORMAL", null, null, notes = reason)

    override fun scanInventory(
        baseUrl: String,
        accessToken: String,
        barcode: String,
        warehouseId: String,
    ) = com.wmsplatform.api.ServerScanResult("PRODUCT", null, null, null, emptyList())
}

class SessionManagerTest {
    @Test
    fun workerPinLoginSavesEncryptedSessionContractAndExpiry() {
        val storage = InMemorySessionStorage()
        val api = FakeWmsApi()
        var nowMs = 1_000_000L
        val manager = SessionManager(api, storage, clockMs = { nowMs })

        val session = manager.loginWithPin("http://10.0.2.2:3030/api/v1/", "acme", "Worker@Acme.COM", "1234")

        assertEquals("http://10.0.2.2:3030/api/v1", session.baseUrl)
        assertEquals("worker@acme.com", session.email)
        assertEquals("WORKER", session.role)
        assertEquals("acc-1", session.accessToken)
        assertEquals("ref-1", session.refreshToken)
        assertEquals(1_000_000L + 3_600_000L, session.expiresAtEpochMs)
        assertNotNull(storage.loadSession())
    }

    @Test
    fun pinLoginRejectsNonWorkerRoleAndRevokesIssuedToken() {
        val storage = InMemorySessionStorage()
        val api = FakeWmsApi().apply {
            pinHandler = { _, _, _, _ -> TokenPayload("mgr-acc", "mgr-ref", "MANAGER", 3600) }
        }
        val manager = SessionManager(api, storage)

        val err = assertThrows(ApiException::class.java) {
            manager.loginWithPin("http://10.0.2.2:3030/api/v1", "acme", "mgr@acme.com", "1234")
        }

        assertEquals(403, err.statusCode)
        assertNull(storage.loadSession())
        assertEquals(listOf("mgr-acc"), api.logoutTokens)
    }

    @Test
    fun proactivelyRefreshesTokenNearExpiry() = runBlocking {
        val storage = InMemorySessionStorage()
        val api = FakeWmsApi()
        var nowMs = 10_000L
        val manager = SessionManager(api, storage, clockMs = { nowMs }, refreshLeewayMs = 30_000L)

        storage.saveSession(
            AuthSession(
                baseUrl = "http://10.0.2.2:3030/api/v1",
                tenantSlug = "acme",
                email = "worker@acme.com",
                accessToken = "acc-old",
                refreshToken = "ref-old",
                role = "WORKER",
                expiresAtEpochMs = 25_000L,
            ),
        )

        val seenTokens = mutableListOf<String>()
        val result = manager.withValidSession { _, token ->
            seenTokens += token
            listOf(WorkerTask("t1", "Pick", "PICK", "ASSIGNED", "HIGH", null, 1.0))
        }

        assertEquals(1, api.refreshCalls)
        assertEquals(listOf("acc-2"), seenTokens)
        assertEquals(1, result.size)
        assertEquals("acc-2", storage.loadSession()?.accessToken)
    }

    @Test
    fun reactiveRefreshOn401RetriesOnceAndSerializesConcurrentCalls() = runBlocking {
        val storage = InMemorySessionStorage()
        val api = FakeWmsApi().apply {
            refreshHandler = { _, refreshToken ->
                assertEquals("ref-1", refreshToken)
                Thread.sleep(40)
                TokenPayload("acc-2", "ref-2", "WORKER", 3600)
            }
        }
        val manager = SessionManager(api, storage, clockMs = { 1_000L })
        storage.saveSession(
            AuthSession(
                baseUrl = "http://10.0.2.2:3030/api/v1",
                tenantSlug = "acme",
                email = "worker@acme.com",
                accessToken = "acc-1",
                refreshToken = "ref-1",
                role = "WORKER",
                expiresAtEpochMs = 3_600_000L,
            ),
        )

        val results = (1..5).map { idx ->
            async {
                manager.withValidSession { _, token ->
                    if (token == "acc-1") {
                        throw ApiException("Session expired", statusCode = 401)
                    }
                    "ok-$idx-$token"
                }
            }
        }.awaitAll()

        assertEquals(1, api.refreshCalls)
        assertTrue(results.all { it.endsWith("-acc-2") })
        assertEquals("ref-2", storage.loadSession()?.refreshToken)
    }

    @Test
    fun revokedOrExpiredRefreshClearsSessionAndThrowsSessionExpired() = runBlocking {
        val storage = InMemorySessionStorage()
        val api = FakeWmsApi().apply {
            refreshHandler = { _, _ -> throw ApiException("Session is no longer valid", statusCode = 401) }
        }
        val manager = SessionManager(api, storage, clockMs = { 1_000L })
        storage.saveSession(
            AuthSession(
                baseUrl = "http://10.0.2.2:3030/api/v1",
                tenantSlug = "acme",
                email = "worker@acme.com",
                accessToken = "acc-revoked",
                refreshToken = "ref-revoked",
                role = "WORKER",
                expiresAtEpochMs = 3_600_000L,
            ),
        )

        var thrown: SessionExpiredException? = null
        try {
            manager.withValidSession { _, _ ->
                throw ApiException("Session is no longer valid", statusCode = 401)
            }
        } catch (err: SessionExpiredException) {
            thrown = err
        }

        assertNotNull(thrown)
        assertNull(storage.loadSession())
    }

    @Test
    fun forbidden403DoesNotClearLocalSession() = runBlocking {
        val storage = InMemorySessionStorage()
        val api = FakeWmsApi()
        val manager = SessionManager(api, storage, clockMs = { 1_000L })
        storage.saveSession(
            AuthSession(
                baseUrl = "http://10.0.2.2:3030/api/v1",
                tenantSlug = "acme",
                email = "worker@acme.com",
                accessToken = "acc-1",
                refreshToken = "ref-1",
                role = "WORKER",
                expiresAtEpochMs = 3_600_000L,
            ),
        )

        var caught: ApiException? = null
        try {
            manager.withValidSession { _, _ ->
                throw ApiException("Forbidden", statusCode = 403)
            }
        } catch (err: ApiException) {
            caught = err
        }

        assertEquals(403, caught?.statusCode)
        assertEquals(0, api.refreshCalls)
        assertNotNull(storage.loadSession())
    }

    @Test
    fun networkFailureDuringRefreshPreservesSessionAndLogoutAlwaysClearsLocalSession() = runBlocking {
        val storage = InMemorySessionStorage()
        val api = FakeWmsApi().apply {
            refreshHandler = { _, _ -> throw IOException("No network") }
            logoutHandler = { _, _ -> throw IOException("Server unreachable") }
        }
        val manager = SessionManager(api, storage, clockMs = { 1_000L })
        storage.saveSession(
            AuthSession(
                baseUrl = "http://10.0.2.2:3030/api/v1",
                tenantSlug = "acme",
                email = "worker@acme.com",
                accessToken = "acc-1",
                refreshToken = "ref-1",
                role = "WORKER",
                expiresAtEpochMs = 3_600_000L,
            ),
        )

        var networkFailure: IOException? = null
        try {
            manager.withValidSession { _, _ ->
                throw ApiException("Token invalid", statusCode = 401)
            }
        } catch (err: IOException) {
            networkFailure = err
        }

        assertNotNull(networkFailure)
        assertNotNull(storage.loadSession())

        val logoutResult = manager.logout()
        assertEquals(false, logoutResult.serverRevoked)
        assertNotNull(logoutResult.warning)
        assertNull(storage.loadSession())
    }
}
