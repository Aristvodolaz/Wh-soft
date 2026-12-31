package com.wmsplatform.offline

import android.os.Process
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.wmsplatform.ui.LoadingProgress
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A real death of the process, in two launches (skipped in an ordinary run):
 * adb shell am instrument -w -e class com.wmsplatform.offline.ProcessKillInstrumentedTest -e killPhase write com.wmsplatform.test/androidx.test.runner.AndroidJUnitRunner
 * ends with "Process crashed", as intended; then the same with killPhase verify must pass.
 */
@RunWith(AndroidJUnit4::class)
class ProcessKillInstrumentedTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val phase = InstrumentationRegistry.getArguments().getString("killPhase")

    @Test
    fun write() {
        assumeTrue(phase == "write")
        context.deleteDatabase(FILE)
        val store = SqliteLocalStore(context, FILE)
        store.upsertTask(task("t1", status = "IN_PROGRESS"))
        val ops = (1..50).map { store.enqueue(NewOp("TASK_START", "t$it", """{"n":$it}""", "2026-12-25T08:00:00Z"), 0L) }
        store.markSending(ops.take(20).map { it.opId })
        LoadingProgress(context).write(FILE, 17)
        store.transaction {
            store.enqueue(NewOp("TASK_FAIL", "half", "{}", "2026-12-25T08:00:00Z"), 0L)
            Process.killProcess(Process.myPid())
            Thread.sleep(10_000)
        }
    }

    @Test
    fun verify() {
        assumeTrue(phase == "verify")
        try {
            val store = SqliteLocalStore(context, FILE)
            assertEquals(20, store.recoverInterrupted())
            assertEquals("in order; the unfinished transaction is gone", (1..50).map { "t$it" }, store.pending(100).map { it.taskId })
            assertEquals("IN_PROGRESS", store.tasks().single().status)
            assertEquals(17, LoadingProgress(context).read(FILE))
        } finally {
            context.deleteDatabase(FILE)
            context.getSharedPreferences("loading_progress", 0).edit().remove(FILE).commit()
        }
    }

    private companion object {
        const val FILE = "wms_kill_test.db"
    }
}
