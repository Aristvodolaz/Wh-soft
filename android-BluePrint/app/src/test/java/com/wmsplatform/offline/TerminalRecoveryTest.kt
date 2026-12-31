package com.wmsplatform.offline

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.SyncApi
import com.wmsplatform.api.SyncOperationPayload
import com.wmsplatform.api.SyncPullPage
import com.wmsplatform.api.TaskPage
import com.wmsplatform.api.TokenPayload
import com.wmsplatform.api.WmsApi
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.data.AuthSession
import com.wmsplatform.data.OfflineTaskController
import com.wmsplatform.data.SessionExpiredException
import com.wmsplatform.data.SessionManager
import com.wmsplatform.data.SessionStorage
import com.wmsplatform.data.TaskWorkflowController
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException

private class ProcessKilled : Error()

/** Dies before the [killAt]-th state change; every change after that never happens either. */
private class KillingStore(private val inner: InMemoryLocalStore, private val killAt: Int) : LocalStore by inner {
    var writes = 0
        private set

    private fun <T> write(block: () -> T): T {
        if (++writes >= killAt) throw ProcessKilled()
        return block()
    }

    override fun enqueue(op: NewOp, nowMs: Long) = write { inner.enqueue(op, nowMs) }
    override fun markSending(opIds: List<String>) = write { inner.markSending(opIds) }
    override fun complete(opId: String) = write { inner.complete(opId) }
    override fun reject(opId: String, code: String, message: String) = write { inner.reject(opId, code, message) }
    override fun requeue(opIds: List<String>) = write { inner.requeue(opIds) }
    override fun upsertTask(task: WorkerTask) = write { inner.upsertTask(task) }
    override fun setCursor(cursor: String?) = write { inner.setCursor(cursor) }
}

private class MemorySessions(var session: AuthSession?) : SessionStorage {
    var cleared = 0
    override fun baseUrl() = "https://wms.test"
    override fun lastTenantSlug() = "demo"
    override fun lastEmail() = session?.email.orEmpty()
    override fun loadSession() = session
    override fun saveSession(session: AuthSession) {
        this.session = session
    }
    override fun clearSession() {
        session = null
        cleared++
    }
}

/** Auth side of the server: 1 h access tokens, rotating refresh token valid for 7 days. */
private class AuthServer(private val clock: () -> Long) : WmsApi {
    var online = true
    var refreshes = 0
    private var refreshToken = "r0"
    private var refreshExpiresAt = clock() + 7 * 24 * 3_600_000L

    override fun refresh(baseUrl: String, refreshToken: String): TokenPayload {
        if (!online) throw IOException("no network")
        if (refreshToken != this.refreshToken || clock() > refreshExpiresAt) throw ApiException("revoked", 401)
        this.refreshToken = "r${++refreshes}"
        refreshExpiresAt = clock() + 7 * 24 * 3_600_000L
        return TokenPayload("a$refreshes", this.refreshToken, "WORKER", 3_600)
    }

    private fun no(): Nothing = throw UnsupportedOperationException()
    override fun login(baseUrl: String, email: String, password: String, tenantSlug: String): TokenPayload = no()
    override fun loginWithPin(baseUrl: String, email: String, pin: String, tenantSlug: String): TokenPayload = no()
    override fun logout(baseUrl: String, accessToken: String) = no()
    override fun myTasks(baseUrl: String, accessToken: String, cursor: String?, limit: Int?, search: String?): TaskPage = no()
    override fun getTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask = no()
    override fun claimTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask = no()
    override fun autoAssign(baseUrl: String, accessToken: String, warehouseId: String, type: String?): WorkerTask =
        throw UnsupportedOperationException()

    override fun startTask(baseUrl: String, accessToken: String, taskId: String): WorkerTask = no()
    override fun completeTask(baseUrl: String, accessToken: String, taskId: String, notes: String?): WorkerTask = no()
    override fun failTask(baseUrl: String, accessToken: String, taskId: String, reason: String): WorkerTask = no()
    override fun scanInventory(baseUrl: String, accessToken: String, barcode: String, warehouseId: String) = no()
}

class TerminalRecoveryTest {
    private var now = 5_000_000L
    private val server = FakeSyncServer()

    private fun controller(
        store: LocalStore,
        sync: SyncApi = server,
        auth: AuthorizedCall = NoAuth,
        sessions: SessionManager = SessionManager(AuthServer { now }, MemorySessions(null)),
    ) = OfflineTaskController(
        store = store,
        engine = SyncEngine(store, sync, auth, clockMs = { now }, random = { 0L }),
        online = TaskWorkflowController(AuthServer { now }, sessions),
        clockMs = { now },
    )

    /** Kill at every write of "complete a task"; after a restart it is either absent or applied exactly once. */
    @Test
    fun killAtEveryStepNeverLosesOrDoublesAnAction() = runBlocking {
        var killAt = 1
        while (true) {
            val inner = InMemoryLocalStore()
            val server = FakeSyncServer()
            inner.upsertTask(task("t1", status = "IN_PROGRESS", type = "PACK"))
            val store = KillingStore(inner, killAt)
            val killed = try {
                controller(store, server).completeTask("t1")
                false
            } catch (_: ProcessKilled) {
                true
            }
            // Restart: a new engine on what reached the disk.
            controller(inner, server).syncNow()

            val status = server.applied.size
            if (status == 0) {
                assertEquals("kill at write $killAt", "IN_PROGRESS", inner.tasks().singleOrNull()?.status ?: "IN_PROGRESS")
            }
            assertTrue("kill at write $killAt", status <= 1)
            assertEquals("kill at write $killAt", 0, inner.counts().pending)
            if (!killed) break
            killAt++
        }
        assertTrue("the sweep must cover enqueue, send and acknowledge", killAt > 4)
    }

    @Test
    fun refusalFoundByBackgroundSyncRestoresTheServerStateAndCanBeDismissed() = runBlocking {
        val store = InMemoryLocalStore()
        store.upsertTask(task("t1", status = "IN_PROGRESS", type = "PACK"))
        server.serverTasks = listOf(task("t1", status = "IN_PROGRESS", type = "PACK"))
        server.refuseTypes += "TASK_COMPLETE"
        server.pushScript.addLast(IOException("offline"))
        val controller = controller(store)
        controller.syncNow() // sets a cursor, so the later pull would be a delta
        assertEquals("COMPLETED", controller.completeTask("t1").status)
        assertEquals("NETWORK", controller.problems().single().errorCode)

        controller.syncNow()

        assertEquals("IN_PROGRESS", store.tasks().single().status)
        assertEquals("the pull after a refusal is a full snapshot", null, server.pullCalls.last().first)
        val refused = controller.problems().single()
        assertEquals(OpStatus.REJECTED, refused.status)
        controller.dismissRejected(refused.opId)
        assertTrue(controller.problems().isEmpty())
    }

    @Test
    fun queuedActionCannotBeDismissed() = runBlocking {
        val store = InMemoryLocalStore()
        val op = store.enqueue(NewOp("TASK_START", "t1", "{}", "2026-12-25T08:00:00Z"), now)

        controller(store).dismissRejected(op.opId)

        assertEquals(1, store.counts().pending)
    }

    @Test
    fun throttleForbiddenAndForeignAnswersKeepTheQueue() = runBlocking {
        val store = InMemoryLocalStore()
        store.enqueue(NewOp("TASK_START", "t1", "{}", "2026-12-25T08:00:00Z"), now)
        val engine = SyncEngine(store, server, NoAuth, clockMs = { now }, random = { 0L })
        val failures = listOf(
            ApiException("too many", 429),
            ApiException("subscription", 403),
            ApiException("not found", 404),
            ApiException("no results in answer"),
            IllegalArgumentException("<html>captive portal</html>"),
        )
        failures.forEach {
            server.pushScript.addLast(it)
            assertEquals(SyncOutcome.OFFLINE, engine.flush(force = true).outcome)
        }
        assertEquals(OutboxCounts(pending = 1, rejected = 0), store.counts())
    }

    @Test
    fun actionTakenWhileAPullIsInFlightIsNotOverwritten() = runBlocking {
        val store = InMemoryLocalStore()
        store.upsertTask(task("t1", status = "ASSIGNED"))
        val slow = object : SyncApi by server {
            override fun pull(baseUrl: String, accessToken: String, since: String?, until: String?, nextCursor: String?, taskDataHash: String?) =
                SyncPullPage(listOf(task("t1", status = "ASSIGNED")), "2026-12-25T08:00:00Z", null).also {
                    store.upsertTask(task("t1", status = "IN_PROGRESS"))
                    store.enqueue(NewOp("TASK_START", "t1", "{}", "2026-12-25T08:00:00Z"), now)
                }
        }

        SyncEngine(store, slow, NoAuth).pullTasks()

        assertEquals("IN_PROGRESS", store.tasks().single().status)
    }

    @Test
    fun queueIsNeverSentUnderAnotherAccount() = runBlocking {
        val store = InMemoryLocalStore()
        val mine = AuthSession("https://wms.test", "demo", "a@wms.test", "a0", "r0", "WORKER", now + 3_600_000L)
        store.setOwner(ownerKey(mine))
        store.enqueue(NewOp("TASK_START", "t1", "{}", "2026-12-25T08:00:00Z"), now)
        // Killed after the second worker's login was saved, before the device data was claimed.
        val sessions = MemorySessions(mine.copy(email = "b@wms.test"))
        val auth = SessionAuth(SessionManager(AuthServer { now }, sessions, { now }), sessions, store)

        assertEquals(SyncOutcome.AUTH_REQUIRED, SyncEngine(store, server, auth).flush().outcome)
        assertTrue(server.batches.isEmpty())
        assertEquals(1, store.counts().pending)
    }

    /**
     * A JVM simulation of a shift in virtual time, not a device measurement: no battery, Doze,
     * SQLite or radio. 9 hours, hourly network outages of up to 40 minutes, a restart every 50
     * minutes, expiring access tokens and lost responses.
     */
    @Test
    fun simulatedShiftKeepsTheSessionAndAppliesEveryActionOnce() = runBlocking {
        val start = now
        val store = InMemoryLocalStore()
        val authServer = AuthServer { now }
        val sessions = MemorySessions(
            AuthSession("https://wms.test", "demo", "a@wms.test", "a0", "r0", "WORKER", now + 3_600_000L),
        )
        var online = true
        val link = object : SyncApi by server {
            override fun push(baseUrl: String, accessToken: String, deviceId: String, operations: List<SyncOperationPayload>) =
                if (online) server.push(baseUrl, accessToken, deviceId, operations) else throw IOException("offline")

            override fun pull(baseUrl: String, accessToken: String, since: String?, until: String?, nextCursor: String?, taskDataHash: String?) =
                if (online) SyncPullPage(emptyList(), "2026-12-25T08:00:00Z", null) else throw IOException("offline")
        }
        fun boot(): OfflineTaskController {
            val manager = SessionManager(authServer, sessions, { now })
            return controller(store, link, SessionAuth(manager, sessions, store), manager)
        }

        var app = boot()
        var tasks = 0
        var reconnectedAt: Long? = null
        var worstSyncMs = 0L
        var deepestQueue = 0
        val shiftMs = 9 * 3_600_000L
        while (now - start < shiftMs) {
            val elapsed = now - start
            val minute = (elapsed / 60_000L) % 60
            val hour = elapsed / 3_600_000L
            val nowOnline = !(minute in 10 until 10 + 5 * (hour % 8 + 1))
            if (nowOnline && !online) reconnectedAt = now
            online = nowOnline
            authServer.online = online

            if (elapsed % (50 * 60_000L) == 0L) app = boot()
            if (elapsed % 90_000L == 0L) {
                val id = "t${++tasks}"
                store.upsertTask(task(id, status = "ASSIGNED", type = "PACK"))
                if (tasks % 25 == 0) server.applyThenLoseResponse.addLast(true)
                app.startTask(id)
                app.completeTask(id)
            }
            if (elapsed % 10_000L == 0L) {
                app.syncNow()
                deepestQueue = maxOf(deepestQueue, store.counts().pending)
                reconnectedAt?.let {
                    if (online && store.counts().pending == 0) {
                        worstSyncMs = maxOf(worstSyncMs, now - it)
                        reconnectedAt = null
                    }
                }
            }
            now += 10_000L
        }
        online = true
        authServer.online = true
        app.syncNow()

        assertTrue("hundreds of operations", server.applied.size >= 700)
        assertEquals(tasks * 2, server.applied.size)
        assertEquals("no action applied twice", server.applied.size, server.applied.toSet().size)
        assertEquals(OutboxCounts(pending = 0, rejected = 0), store.counts())
        assertEquals("never signed out", 0, sessions.cleared)
        assertTrue("access token was rotated", authServer.refreshes >= 6)
        assertTrue("outages built a queue", deepestQueue > 30)
        assertTrue("sync after reconnect took $worstSyncMs ms", worstSyncMs <= 30_000L)
        println("shift: ops=${server.applied.size} deepestQueue=$deepestQueue refreshes=${authServer.refreshes} worstReconnectMs=$worstSyncMs")
    }

    @Test
    fun rejectedLoginOnServerStillKeepsTheQueue() = runBlocking {
        val store = InMemoryLocalStore()
        store.enqueue(NewOp("TASK_START", "t1", "{}", "2026-12-25T08:00:00Z"), now)
        val sessions = MemorySessions(AuthSession("https://wms.test", "demo", "a@wms.test", "a", "stale", "WORKER", now - 1))
        val auth = SessionAuth(SessionManager(AuthServer { now }, sessions, { now }), sessions, store)
        try {
            controller(store, auth = auth).syncNow()
            fail("expected SessionExpiredException")
        } catch (_: SessionExpiredException) {
            assertEquals(1, store.counts().pending)
        }
    }
}
