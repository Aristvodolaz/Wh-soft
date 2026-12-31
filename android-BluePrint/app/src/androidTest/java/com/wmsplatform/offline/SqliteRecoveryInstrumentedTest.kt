package com.wmsplatform.offline

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import com.wmsplatform.api.mapTask
import com.wmsplatform.data.AuthSession
import com.wmsplatform.data.SessionManager
import com.wmsplatform.data.loadingPlanOf
import com.wmsplatform.ui.LoadingProgress
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import java.io.IOException

/** What the terminal does after a kill, a refusal, a lost answer and a change of worker, on the real SQLite file. */
@RunWith(AndroidJUnit4::class)
class SqliteRecoveryInstrumentedTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext
    private val fileName = "wms_recovery_${System.nanoTime()}.db"
    private val server = FakeSyncServer()

    private fun open() = SqliteLocalStore(context, fileName)

    @After
    fun deleteTestDatabase() {
        context.deleteDatabase(fileName)
    }

    @Test
    fun killAtEveryStepNeverLosesOrDoublesAnAction() = runBlocking { killAtEveryWrite(::open) }

    @Test
    fun refusalSurvivesRestartAndTheServerStateComesBack() = runBlocking {
        val inProgress = task("t1", status = "IN_PROGRESS", type = "PACK")
        open().upsertTask(inProgress)
        server.serverTasks = listOf(inProgress)
        server.refuseTypes += "TASK_COMPLETE"
        server.pushScript.addLast(IOException("offline"))
        offlineController(open(), server).completeTask("t1")
        assertEquals("COMPLETED", open().tasks().single().status)

        offlineController(open(), server).syncNow()

        val restarted = offlineController(open(), server)
        assertEquals("IN_PROGRESS", open().tasks().single().status)
        val refused = restarted.problems().single()
        assertEquals("Задание уже не назначено вам", refused.errorMessage)
        restarted.syncNow()
        assertEquals("a refused action is not sent again", 2, server.batches.size)
        restarted.dismissRejected(refused.opId)
        assertEquals(OutboxCounts(pending = 0, rejected = 0), open().counts())
    }

    @Test
    fun actionWhoseAnswerWasLostIsSentAgainUnderTheSameIdAndAppliedOnce() = runBlocking {
        val op = open().enqueue(NewOp("TASK_START", "t1", "{}", "2026-12-25T08:00:00Z"), 0L)
        server.applyThenLoseResponse.addLast(true)

        offlineController(open(), server).syncNow()
        assertEquals(1, open().counts().pending)
        offlineController(open(), server).syncNow()

        assertEquals(listOf(listOf(op.opId), listOf(op.opId)), server.batches)
        assertEquals(listOf(op.opId), server.applied)
        assertEquals(0, open().counts().pending)
    }

    @Test
    fun anotherWorkerNeitherSendsNorSeesTheWorkOfThePreviousOne() = runBlocking {
        val mine = AuthSession("https://wms.test", "demo", "a@wms.test", "a0", "r0", "WORKER", 3_600_000L)
        val other = mine.copy(email = "b@wms.test")
        OfflineOwnership.claim(open(), ownerKey(mine))
        open().upsertTask(task("t1", status = "IN_PROGRESS"))
        open().enqueue(NewOp("TASK_START", "t1", "{}", "2026-12-25T08:00:00Z"), 0L)

        try {
            OfflineOwnership.claim(open(), ownerKey(other))
            fail("unsent work must keep the terminal")
        } catch (_: OfflineAccountConflict) {
        }
        val sessions = MemorySessions(other)
        val auth = SessionAuth(SessionManager(AuthServer { 0L }, sessions, { 0L }), sessions, open())
        assertEquals(SyncOutcome.AUTH_REQUIRED, SyncEngine(open(), server, auth).flush().outcome)
        assertTrue(server.batches.isEmpty())
        assertEquals(ownerKey(mine), open().owner())

        sessions.session = mine
        assertEquals(SyncOutcome.SYNCED, SyncEngine(open(), server, auth).flush().outcome)
        OfflineOwnership.claim(open(), ownerKey(other))
        assertTrue(open().tasks().isEmpty())
        assertNull(open().cursor())
    }

    @Test
    fun loadingSchemeAndStepAreThereAfterRestartWithoutNetwork() {
        val load = mapTask(
            """{"data":{"id":"load-$fileName","title":"Погрузка","type":"LOAD","status":"IN_PROGRESS","priority":"NORMAL",
            "warehouseId":"w1","quantity":2,"metadata":{"loadingPlan":{"vehicle":{"length":400,"width":200,"height":200},
            "steps":[{"n":1,"name":"Коробка","sku":"BOX","order":"SO-1","stop":2,"weightKg":10.5,"x":0,"y":0,"z":0,
            "dx":60,"dy":40,"dz":30,"paint":0,"place":"На пол"},{"n":2,"name":"Коробка","sku":"BOX","order":"SO-1","stop":1,
            "weightKg":10.5,"x":60,"y":0,"z":0,"dx":60,"dy":40,"dz":30,"paint":1,"place":"На пол"}],"warnings":[]}}}}""",
        )
        open().upsertTask(load)
        LoadingProgress(context).write(load.id, 1)
        try {
            assertEquals(listOf(1, 2), loadingPlanOf(open().tasks().single())!!.boxes.map { it.number })
            assertEquals(1, LoadingProgress(context).read(load.id))
        } finally {
            context.getSharedPreferences("loading_progress", 0).edit().remove(load.id).commit()
        }
    }
}
