package com.wmsplatform.offline

import android.database.sqlite.SQLiteConstraintException
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.wmsplatform.api.WorkerTask
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith

/**
 * Runs on a device or emulator. Uses its own database file, so the terminal's real data is never touched.
 * Covers what JVM tests cannot: SQLite persistence across reopen, unique opId, and the schema.
 */
@RunWith(AndroidJUnit4::class)
class SqliteLocalStoreInstrumentedTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val fileName = "wms_test_${System.nanoTime()}.db"

    @After
    fun deleteTestDatabase() {
        context.deleteDatabase(fileName)
    }

    @Test
    fun outboxSurvivesReopenWithOrderStateAndCursor() {
        val first = SqliteLocalStore(context, fileName)
        val device = first.deviceId()
        val start = first.enqueue(NewOp("TASK_START", "t1", """{"taskId":"t1"}""", "2026-12-21T10:00:00Z"), 0L)
        val complete = first.enqueue(NewOp("TASK_COMPLETE", "t1", """{"taskId":"t1","notes":"ок"}""", "2026-12-21T10:05:00Z"), 0L)
        first.upsertTask(WorkerTask("t1", "Приёмка", "RECEIVE", "IN_PROGRESS", "NORMAL", null, 4.0))
        first.setCursor("2026-12-21T10:05:00Z")
        first.markSending(listOf(start.opId)) // the process dies while this batch is in flight

        val reopened = SqliteLocalStore(context, fileName)

        assertEquals(device, reopened.deviceId())
        assertEquals(1, reopened.recoverInterrupted())
        val queue = reopened.pending(10)
        assertEquals(listOf(start.opId, complete.opId), queue.map { it.opId })
        assertEquals(listOf("TASK_START", "TASK_COMPLETE"), queue.map { it.type })
        assertEquals("t1", queue.first().taskId)
        assertEquals("""{"taskId":"t1","notes":"ок"}""", queue.last().payloadJson)
        assertEquals("2026-12-21T10:05:00Z", reopened.cursor())
        assertEquals("IN_PROGRESS", reopened.tasks().single().status)
        assertTrue(reopened.taskIdsWithOpenOps().contains("t1"))
    }

    @Test
    fun everyCommitReachesTheDiskBeforeItIsReported() {
        val store = SqliteLocalStore(context, fileName)
        store.setOwner("ivan")
        fun pragma(name: String) = store.pragma(name).lowercase()
        assertNotEquals("wal", pragma("journal_mode"))
        assertEquals("FULL is 2", "2", pragma("synchronous"))
    }

    @Test
    fun seqKeepsIncreasingAfterRowsAreRemoved() {
        val store = SqliteLocalStore(context, fileName)
        val first = store.enqueue(NewOp("TASK_START", "t1", "{}", "2026-12-21T10:00:00Z"), 0L)
        store.complete(first.opId)

        val next = store.enqueue(NewOp("TASK_START", "t2", "{}", "2026-12-21T10:01:00Z"), 0L)

        assertTrue(next.seq > first.seq)
    }

    @Test
    fun opIdIsUniqueInTheDatabase() {
        val store = SqliteLocalStore(context, fileName)
        val op = NewOp("TASK_START", "t1", "{}", "2026-12-21T10:00:00Z", opId = "11111111-1111-4111-8111-111111111111")
        store.enqueue(op, 0L)

        try {
            store.enqueue(op, 0L)
            fail("a duplicate opId must not be stored twice")
        } catch (_: SQLiteConstraintException) {
            // expected
        }
        assertEquals(1, store.counts().pending)
    }

    @Test
    fun rejectedRowsAndRetryStateSurviveReopen() {
        val store = SqliteLocalStore(context, fileName)
        val refused = store.enqueue(NewOp("TASK_START", "t1", "{}", "2026-12-21T10:00:00Z"), 0L)
        val retried = store.enqueue(NewOp("TASK_COMPLETE", "t2", "{}", "2026-12-21T10:01:00Z"), 0L)
        store.reject(refused.opId, "TASK_STATE", "Не назначено")
        store.scheduleRetry(retried.opId, 9_999_999L, "HTTP_503", "unavailable")

        val reopened = SqliteLocalStore(context, fileName)

        val rejected = reopened.rejected().single()
        assertEquals(refused.opId, rejected.opId)
        assertEquals("Не назначено", rejected.errorMessage)
        val pending = reopened.pending(10).single()
        assertEquals(1, pending.attempts)
        assertEquals(9_999_999L, pending.nextAttemptAt)
        assertEquals(OutboxCounts(pending = 1, rejected = 1), reopened.counts())
        assertNull(reopened.cursor())
    }

    @Test
    fun completedOperationIsRemovedAndNotRedelivered() {
        val store = SqliteLocalStore(context, fileName)
        val op = store.enqueue(NewOp("TASK_FAIL", "t3", """{"notes":"нет товара"}""", "2026-12-21T10:00:00Z"), 0L)
        store.complete(op.opId)

        val reopened = SqliteLocalStore(context, fileName)

        assertEquals(OutboxCounts(pending = 0, rejected = 0), reopened.counts())
        assertTrue(reopened.pending(10).isEmpty())
    }

    @Test
    fun largeTaskDataSurvivesReopenAndGoesWithTheCache() {
        val json = "{\"x\":\"" + "я".repeat(1_500_000) + "\"}"
        SqliteLocalStore(context, fileName).setTaskData(json)

        val reopened = SqliteLocalStore(context, fileName)

        assertEquals(json, reopened.taskData())
        reopened.setTaskData("{}")
        assertEquals("{}", reopened.taskData())
        reopened.clearCache()
        assertNull(reopened.taskData())
    }
}
