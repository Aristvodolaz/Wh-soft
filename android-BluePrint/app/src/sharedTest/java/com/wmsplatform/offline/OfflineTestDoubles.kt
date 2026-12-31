package com.wmsplatform.offline

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.SyncApi
import com.wmsplatform.api.SyncOperationPayload
import com.wmsplatform.api.SyncOpResult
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
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import java.io.IOException

/**
 * In-memory [LocalStore] with the same rules as SqliteLocalStore, including rollback of a failed
 * transaction. Restart is modelled by keeping the same store and building a new SyncEngine on it.
 */
class InMemoryLocalStore(private val device: String = "device-test") : LocalStore {
    private val ops = LinkedHashMap<String, OutboxOp>()
    private val taskRows = LinkedHashMap<String, WorkerTask>()
    private var seq = 0L
    private var cursorValue: String? = null

    override fun <T> transaction(block: () -> T): T {
        val opsBefore = LinkedHashMap(ops)
        val tasksBefore = LinkedHashMap(taskRows)
        val cursorBefore = cursorValue
        val ownerBefore = ownerValue
        try {
            return block()
        } catch (failure: Throwable) {
            ops.clear(); ops.putAll(opsBefore)
            taskRows.clear(); taskRows.putAll(tasksBefore)
            cursorValue = cursorBefore
            ownerValue = ownerBefore
            throw failure
        }
    }

    override fun enqueue(op: NewOp, nowMs: Long): OutboxOp {
        val row = OutboxOp(op.opId, ++seq, op.type, op.taskId, op.payloadJson, op.occurredAt,
            OpStatus.PENDING, 0, 0L, null, null)
        ops[op.opId] = row
        return row
    }

    override fun pending(limit: Int): List<OutboxOp> =
        ops.values.filter { it.status == OpStatus.PENDING }.sortedBy { it.seq }.take(limit)

    override fun markSending(opIds: List<String>) = set(opIds) { it.copy(status = OpStatus.SENDING) }

    override fun recoverInterrupted(): Int {
        val stuck = ops.values.filter { it.status == OpStatus.SENDING }.map { it.opId }
        set(stuck) { it.copy(status = OpStatus.PENDING) }
        return stuck.size
    }

    override fun complete(opId: String) {
        ops.remove(opId)
    }

    override fun reject(opId: String, code: String, message: String) {
        set(listOf(opId)) { it.copy(status = OpStatus.REJECTED, errorCode = code, errorMessage = message) }
    }

    override fun scheduleRetry(opId: String, nextAttemptAt: Long, code: String, message: String) {
        set(listOf(opId)) {
            it.copy(status = OpStatus.PENDING, attempts = it.attempts + 1, nextAttemptAt = nextAttemptAt,
                errorCode = code, errorMessage = message)
        }
    }

    override fun requeue(opIds: List<String>) = set(opIds) { it.copy(status = OpStatus.PENDING) }

    override fun rejected(): List<OutboxOp> = ops.values.filter { it.status == OpStatus.REJECTED }.sortedBy { it.seq }

    override fun counts(): OutboxCounts = OutboxCounts(
        pending = ops.values.count { it.status != OpStatus.REJECTED },
        rejected = ops.values.count { it.status == OpStatus.REJECTED },
    )

    override fun taskIdsWithOpenOps(): Set<String> = ops.values
        .filter { it.status == OpStatus.PENDING || it.status == OpStatus.SENDING }
        .mapNotNull { it.taskId }.toSet()

    override fun tasks(): List<WorkerTask> = taskRows.values.sortedBy { it.id }

    override fun upsertTask(task: WorkerTask) {
        taskRows[task.id] = task
    }

    override fun deleteTasks(ids: Collection<String>) {
        ids.forEach { taskRows.remove(it) }
    }

    private var taskDataValue: String? = null

    override fun taskData(): String? = taskDataValue

    override fun setTaskData(json: String?) {
        taskDataValue = json
    }

    override fun cursor(): String? = cursorValue

    override fun setCursor(cursor: String?) {
        cursorValue = cursor
    }

    private var warehouseValue: String? = null

    override fun warehouse(): String? = warehouseValue

    override fun setWarehouse(id: String) {
        warehouseValue = id
    }

    private var ownerValue: String? = null

    override fun owner(): String? = ownerValue

    override fun setOwner(owner: String) {
        ownerValue = owner
    }

    override fun clearCache() {
        taskRows.clear()
        taskDataValue = null
        cursorValue = null
        warehouseValue = null
    }

    override fun deviceId(): String = device

    /** Snapshot of the outbox in seq order, for assertions. */
    fun allOps(): List<OutboxOp> = ops.values.sortedBy { it.seq }

    private fun set(opIds: List<String>, change: (OutboxOp) -> OutboxOp) {
        for (id in opIds) ops[id]?.let { ops[id] = change(it) }
    }
}

/**
 * Stand-in for the server ledger. It dedupes by opId, halts a batch after RETRY like the real
 * server, and can apply an operation and then lose the response (the classic duplicate case).
 */
class FakeSyncServer : SyncApi {
    /** Effects in the order the server applied them. */
    val applied = mutableListOf<String>()
    val batches = mutableListOf<List<String>>()
    private val ledger = HashMap<String, SyncOpResult>()

    /** One entry per push call: null = normal answer, otherwise thrown before any answer. */
    val pushScript = ArrayDeque<Throwable?>()

    /** Ops that the server applies but whose answer is lost (IOException after the effect). */
    val applyThenLoseResponse = ArrayDeque<Boolean>()

    /** opId -> outcome forced for one call (e.g. RETRY). */
    val forcedOutcome = HashMap<String, String>()

    /** Business refusals by op type, e.g. TASK_START for a task that is no longer assigned. */
    val refuseTypes = HashSet<String>()

    var serverTasks: List<WorkerTask> = emptyList()
    val pullHashes = mutableListOf<String?>()
    val pullCalls = mutableListOf<Triple<String?, String?, String?>>()

    /** Pages served in order by the next pulls; empty means one page with [serverTasks]. */
    val pullQueue = ArrayDeque<SyncPullPage>()

    override fun push(
        baseUrl: String,
        accessToken: String,
        deviceId: String,
        operations: List<SyncOperationPayload>,
    ): List<SyncOpResult> {
        batches += operations.map { it.opId }
        pushScript.removeFirstOrNull()?.let { throw it }
        val loseAnswer = applyThenLoseResponse.removeFirstOrNull() ?: false

        val results = ArrayList<SyncOpResult>()
        var halted = false
        for (op in operations) {
            if (halted) {
                results += SyncOpResult(op.opId, "RETRY", "SKIPPED_ORDER", "earlier op must be retried")
                continue
            }
            ledger[op.opId]?.let { prev ->
                // Same answer class as the real ledger: a settled op is reported as a duplicate.
                val outcome = if (prev.outcome == "APPLIED") "DUPLICATE" else prev.outcome
                results += SyncOpResult(op.opId, outcome, prev.errorCode, prev.errorMessage)
                continue
            }
            forcedOutcome.remove(op.opId)?.let {
                results += SyncOpResult(op.opId, it, "TRANSIENT", "temporary")
                halted = true
                continue
            }
            val result = if (op.type in refuseTypes) {
                SyncOpResult(op.opId, "REJECTED", "TASK_STATE", "Задание уже не назначено вам")
            } else {
                applied += op.opId
                SyncOpResult(op.opId, "APPLIED")
            }
            ledger[op.opId] = result
            results += result
        }
        if (loseAnswer) throw IOException("connection reset after server applied the batch")
        return results
    }

    override fun pull(
        baseUrl: String,
        accessToken: String,
        since: String?,
        until: String?,
        nextCursor: String?,
        taskDataHash: String?,
    ): SyncPullPage {
        pullHashes += taskDataHash
        pullCalls += Triple(since, until, nextCursor)
        pullQueue.removeFirstOrNull()?.let { return it }
        return SyncPullPage(tasks = serverTasks, cursor = "2026-12-21T10:00:00Z", nextCursor = null)
    }
}

/** Runs the block without a real session. */
object NoAuth : AuthorizedCall {
    override suspend fun <T> run(block: suspend (baseUrl: String, accessToken: String) -> T): T =
        block("https://wms.test", "token")
}

/** Simulates an expired session on every call. */
object ExpiredAuth : AuthorizedCall {
    override suspend fun <T> run(block: suspend (baseUrl: String, accessToken: String) -> T): T =
        throw SessionExpiredException("Сессия истекла")
}

fun task(
    id: String,
    status: String = "ASSIGNED",
    type: String = "RECEIVE",
    title: String = "Приёмка $id",
): WorkerTask = WorkerTask(id = id, title = title, type = type, status = status, priority = "NORMAL", description = null, quantity = 5.0)

fun serverError(code: Int): ApiException = ApiException("server $code", code)

class ProcessKilled : Error()

/** Dies before the [killAt]-th state change; every change after that never happens either. */
class KillingStore(private val inner: LocalStore, private val killAt: Int) : LocalStore by inner {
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

class MemorySessions(var session: AuthSession?) : SessionStorage {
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
class AuthServer(private val clock: () -> Long) : WmsApi {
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

fun offlineController(
    store: LocalStore,
    sync: SyncApi,
    auth: AuthorizedCall = NoAuth,
    sessions: SessionManager = SessionManager(AuthServer { 0L }, MemorySessions(null)),
    clock: () -> Long = { 5_000_000L },
) = OfflineTaskController(
    store = store,
    engine = SyncEngine(store, sync, auth, clockMs = clock, random = { 0L }),
    online = TaskWorkflowController(AuthServer(clock), sessions),
    clockMs = clock,
)

/**
 * Kill at every write of "complete a task"; after a restart it is either absent or applied exactly once.
 * [open] opens the same storage anew, as a restarted application does.
 */
suspend fun killAtEveryWrite(open: () -> LocalStore) {
    var killAt = 1
    while (true) {
        val server = FakeSyncServer()
        open().upsertTask(task("t1", status = "IN_PROGRESS", type = "PACK"))
        val killed = try {
            offlineController(KillingStore(open(), killAt), server).completeTask("t1")
            false
        } catch (_: ProcessKilled) {
            true
        }
        val reopened = open()
        offlineController(reopened, server).syncNow()

        val applied = server.applied.size
        if (applied == 0) {
            assertEquals("kill at write $killAt", "IN_PROGRESS", reopened.tasks().singleOrNull()?.status ?: "IN_PROGRESS")
        }
        assertTrue("kill at write $killAt", applied <= 1)
        assertEquals("kill at write $killAt", 0, reopened.counts().pending)
        if (!killed) break
        killAt++
    }
    assertTrue("the sweep must cover enqueue, send and acknowledge", killAt > 4)
}
