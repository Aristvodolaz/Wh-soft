package com.wmsplatform.offline

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.SyncPullPage
import com.wmsplatform.data.SessionExpiredException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.fail
import org.junit.Test
import java.io.IOException

class SyncEngineTest {
    private val store = InMemoryLocalStore()
    private val server = FakeSyncServer()
    private var now = 1_000_000L

    /** Random at its lower bound keeps the backoff deterministic: delay = d / 2. */
    private fun engine(auth: AuthorizedCall = NoAuth) =
        SyncEngine(store, server, auth, clockMs = { now }, random = { 0L })

    private fun enqueue(type: String, taskId: String? = "t1"): String =
        store.enqueue(NewOp(type, taskId, """{"taskId":"$taskId"}""", "2026-12-21T10:00:00Z"), now).opId

    @Test
    fun offlineOperationsStayQueuedInOrderAndNothingIsApplied() = kotlinx.coroutines.runBlocking {
        val a = enqueue("TASK_START")
        val b = enqueue("TASK_COMPLETE")
        val c = enqueue("TASK_START", "t2")
        server.pushScript.addLast(IOException("no route to host"))

        val report = engine().flush()

        assertEquals(SyncOutcome.OFFLINE, report.outcome)
        assertEquals(3, report.pending)
        assertEquals(emptyList<String>(), server.applied)
        assertEquals(listOf(a, b, c), store.pending(10).map { it.opId })
        assertEquals(1, store.allOps().first().attempts)
    }

    @Test
    fun reconnectSendsInEnqueueOrderAfterBackoff() = kotlinx.coroutines.runBlocking {
        val ops = listOf(enqueue("TASK_START"), enqueue("TASK_COMPLETE"), enqueue("TASK_START", "t2"))
        server.pushScript.addLast(IOException("offline"))
        engine().flush()

        // Too early: no request is sent while the first op is in backoff.
        val callsBefore = server.batches.size
        val early = engine().flush()
        assertEquals(SyncOutcome.RETRY_LATER, early.outcome)
        assertEquals(callsBefore, server.batches.size)

        now += 10 * 60_000L
        val report = engine().flush()

        assertEquals(SyncOutcome.SYNCED, report.outcome)
        assertEquals(ops, server.applied)
        assertEquals(0, report.pending)
        assertEquals(0, store.counts().pending)
    }

    @Test
    fun appliedButLostResponseIsResentWithSameOpIdAndNoDuplicateEffect() = kotlinx.coroutines.runBlocking {
        val op = enqueue("TASK_COMPLETE")
        server.applyThenLoseResponse.addLast(true)

        assertEquals(SyncOutcome.OFFLINE, engine().flush().outcome)
        now += 10 * 60_000L
        val report = engine().flush()

        assertEquals(SyncOutcome.SYNCED, report.outcome)
        assertEquals(listOf(op), server.applied)
        assertEquals(listOf(listOf(op), listOf(op)), server.batches)
    }

    @Test
    fun restartWithRowsStuckInSendingResendsThem() = kotlinx.coroutines.runBlocking {
        val a = enqueue("TASK_START")
        val b = enqueue("TASK_COMPLETE")
        // The process died after marking the batch SENDING and before any answer arrived.
        store.markSending(listOf(a, b))

        val report = engine().flush()

        assertEquals(SyncOutcome.SYNCED, report.outcome)
        assertEquals(listOf(a, b), server.applied)
        assertEquals(0, store.counts().pending)
    }

    @Test
    fun rejectedOperationStaysVisibleAndDoesNotBlockLaterOps() = kotlinx.coroutines.runBlocking {
        server.refuseTypes += "TASK_START"
        val refused = enqueue("TASK_START", "t1")
        val ok = enqueue("TASK_FAIL", "t2")

        val report = engine().flush()

        assertEquals(SyncOutcome.SYNCED, report.outcome)
        assertEquals(1, report.rejected)
        assertEquals(listOf(refused), store.rejected().map { it.opId })
        assertEquals("Задание уже не назначено вам", store.rejected().single().errorMessage)
        assertEquals(listOf(ok), server.applied)
        assertEquals(0, store.counts().pending)
    }

    @Test
    fun retryHaltsTheBatchSoLaterOpsNeverRunAheadOfEarlierOnes() = kotlinx.coroutines.runBlocking {
        val first = enqueue("TASK_START")
        val second = enqueue("TASK_COMPLETE")
        val third = enqueue("TASK_FAIL")
        server.forcedOutcome[second] = "RETRY"

        val report = engine().flush()

        assertEquals(SyncOutcome.RETRY_LATER, report.outcome)
        assertEquals(listOf(first), server.applied)
        val rows = store.allOps().associateBy { it.opId }
        assertEquals(1, rows.getValue(second).attempts)
        assertEquals(0, rows.getValue(third).attempts)
        assertEquals(listOf(second, third), store.pending(10).map { it.opId })

        now += 10 * 60_000L
        assertEquals(SyncOutcome.SYNCED, engine().flush().outcome)
        assertEquals(listOf(first, second, third), server.applied)
    }

    @Test
    fun serverErrorIsTransientAndBacksOffTheHeadOp() = kotlinx.coroutines.runBlocking {
        val op = enqueue("TASK_START")
        server.pushScript.addLast(serverError(503))

        val report = engine().flush()

        assertEquals(SyncOutcome.OFFLINE, report.outcome)
        assertNotNull(report.nextAttemptAt)
        assertEquals(1, store.pending(10).single().attempts)
        assertEquals(op, store.pending(10).single().opId)
    }

    @Test
    fun clientErrorRejectsOnlyTheHeadOpAndQueueMovesOn() = kotlinx.coroutines.runBlocking {
        val bad = enqueue("TASK_START")
        val good = enqueue("TASK_COMPLETE")
        server.pushScript.addLast(ApiException("payload invalid", 400))
        server.pushScript.addLast(null)

        val first = engine().flush()
        assertEquals(SyncOutcome.SYNCED, first.outcome)
        assertEquals(listOf(bad), store.rejected().map { it.opId })
        assertEquals(listOf(good), server.applied)
    }

    @Test
    fun expiredSessionKeepsEveryOperationQueued() = kotlinx.coroutines.runBlocking {
        enqueue("TASK_START")
        enqueue("TASK_COMPLETE")

        val report = engine(ExpiredAuth).flush()

        assertEquals(SyncOutcome.AUTH_REQUIRED, report.outcome)
        assertEquals(2, report.pending)
        assertEquals(emptyList<String>(), server.applied)
    }

    @Test
    fun pullKeepsLocalStateOfTasksWithOpenOperations() = kotlinx.coroutines.runBlocking {
        // Worker started t1 offline; the server still says ASSIGNED.
        store.upsertTask(task("t1", status = "IN_PROGRESS"))
        enqueue("TASK_START", "t1")
        server.serverTasks = listOf(task("t1", status = "ASSIGNED"), task("t2"))

        engine().pullTasks()

        assertEquals("IN_PROGRESS", store.tasks().single { it.id == "t1" }.status)
        assertEquals(listOf("t1", "t2"), store.tasks().map { it.id })
    }

    @Test
    fun fullSnapshotRemovesStaleTasksAndStoresCursor() = kotlinx.coroutines.runBlocking {
        store.upsertTask(task("old"))
        server.serverTasks = listOf(task("t1"))

        engine().pullTasks()

        assertEquals(listOf("t1"), store.tasks().map { it.id })
        assertEquals("2026-12-21T10:00:00Z", store.cursor())
    }

    @Test
    fun pullFollowsPagesWithCursorAndDoesNotSkipRows() = kotlinx.coroutines.runBlocking {
        server.pullQueue.addLast(SyncPullPage(listOf(task("t1")), "2026-12-21T10:00:00Z", "2026-12-20T09:00:00Z|t1"))
        server.pullQueue.addLast(SyncPullPage(listOf(task("t2")), "2026-12-21T10:00:00Z", null))

        engine().pullTasks()

        assertEquals(listOf("t1", "t2"), store.tasks().map { it.id })
        assertEquals(listOf(null, "2026-12-20T09:00:00Z|t1"), server.pullCalls.map { it.third })
        assertEquals("2026-12-21T10:00:00Z", server.pullCalls.last().second)
    }

    @Test
    fun expiredSessionDuringPullIsNotSwallowed() = kotlinx.coroutines.runBlocking {
        try {
            engine(ExpiredAuth).pullTasks()
            fail("expected SessionExpiredException")
        } catch (_: SessionExpiredException) {
            // expected
        }
    }

    @Test
    fun backoffDoublesFromTwoSecondsAndStaysUnderTwentySeconds() {
        val low: (Long) -> Long = { 0L }
        val high: (Long) -> Long = { bound -> bound - 1 }

        assertEquals(1_000L, backoffMs(0, low))
        assertEquals(2_000L, backoffMs(0, high))
        assertEquals(4_000L, backoffMs(1, high))
        assertEquals(MAX_BACKOFF_MS, backoffMs(30, high))
        assertEquals(8_000L, backoffMs(3, low))
    }
}
