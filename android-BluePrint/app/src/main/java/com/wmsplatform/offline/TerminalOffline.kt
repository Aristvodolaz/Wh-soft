package com.wmsplatform.offline

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.ListenableWorker
import androidx.work.WorkerParameters
import com.wmsplatform.api.WmsClient
import com.wmsplatform.data.OfflineTaskController
import com.wmsplatform.data.SessionManager
import com.wmsplatform.data.SessionStore
import com.wmsplatform.data.TaskWorkflowController
import java.util.concurrent.TimeUnit

/**
 * Wires the terminal's offline pieces together. One instance per process: the UI and the background
 * worker must share the engine lock and the token refresh lock, or a parallel refresh ends the session.
 */
class TerminalOffline private constructor(context: Context) {
    val client = WmsClient()
    val sessions = SessionStore(context)
    val sessionManager = SessionManager(client, sessions)
    val store: LocalStore = SqliteLocalStore(context)
    val engine = SyncEngine(store, client, SessionAuth(sessionManager, sessions, store))
    val tasks = OfflineTaskController(
        store = store,
        engine = engine,
        online = TaskWorkflowController(client, sessionManager),
        requestSync = { OutboxSyncScheduler.request(context) },
    )

    companion object {
        private var instance: TerminalOffline? = null

        @Synchronized
        fun get(context: Context): TerminalOffline =
            instance ?: TerminalOffline(context.applicationContext).also { instance = it }
    }
}

/** Asks WorkManager to send the outbox as soon as the network is connected. */
object OutboxSyncScheduler {
    private const val WORK_NAME = "outbox-sync"
    private const val FOLLOW_UP_SECONDS = 15L

    fun request(context: Context) = enqueue(context, 0L, ExistingWorkPolicy.KEEP)

    /** The next attempt is a new job, so WorkManager's growing retry backoff never applies. */
    internal fun followUp(context: Context) =
        enqueue(context, FOLLOW_UP_SECONDS, ExistingWorkPolicy.APPEND_OR_REPLACE)

    private fun enqueue(context: Context, delaySeconds: Long, policy: ExistingWorkPolicy) {
        val request = OneTimeWorkRequestBuilder<OutboxSyncWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setInitialDelay(delaySeconds, TimeUnit.SECONDS)
            .build()
        WorkManager.getInstance(context).enqueueUniqueWork(WORK_NAME, policy, request)
    }
}

class OutboxSyncWorker(appContext: Context, params: WorkerParameters) : CoroutineWorker(appContext, params) {
    override suspend fun doWork(): ListenableWorker.Result {
        val outcome = TerminalOffline.get(applicationContext).engine.flush(force = true).outcome
        if (outcome == SyncOutcome.OFFLINE || outcome == SyncOutcome.RETRY_LATER) {
            OutboxSyncScheduler.followUp(applicationContext)
        }
        return ListenableWorker.Result.success()
    }
}
