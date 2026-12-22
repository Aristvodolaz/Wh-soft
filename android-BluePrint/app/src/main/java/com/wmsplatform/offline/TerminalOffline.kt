package com.wmsplatform.offline

import android.content.Context
import androidx.work.BackoffPolicy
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

/** Wires the terminal's offline pieces together; the UI and the background worker both use it. */
class TerminalOffline private constructor(
    val store: LocalStore,
    val engine: SyncEngine,
    val tasks: OfflineTaskController,
) {
    companion object {
        /** Pass the activity's client and session manager: two SessionManagers would race token rotation. */
        fun create(
            context: Context,
            client: WmsClient = WmsClient(),
            sessionManager: SessionManager = SessionManager(client, SessionStore(context.applicationContext)),
        ): TerminalOffline {
            val appContext = context.applicationContext
            val store = SqliteLocalStore(appContext)
            val auth = object : AuthorizedCall {
                override suspend fun <T> run(block: suspend (baseUrl: String, accessToken: String) -> T): T =
                    sessionManager.withValidSession(block)
            }
            val engine = SyncEngine(store, client, auth)
            val tasks = OfflineTaskController(
                store = store,
                engine = engine,
                online = TaskWorkflowController(client, sessionManager),
                requestSync = { OutboxSyncScheduler.request(appContext) },
            )
            return TerminalOffline(store, engine, tasks)
        }
    }
}

/** Asks WorkManager to send the outbox as soon as the network is connected. */
object OutboxSyncScheduler {
    private const val WORK_NAME = "outbox-sync"

    fun request(context: Context) {
        val request = OneTimeWorkRequestBuilder<OutboxSyncWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
            .build()
        // KEEP: one pending sync at a time; new operations join the job that is already waiting.
        WorkManager.getInstance(context).enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.KEEP, request)
    }
}

class OutboxSyncWorker(appContext: Context, params: WorkerParameters) : CoroutineWorker(appContext, params) {
    override suspend fun doWork(): ListenableWorker.Result {
        val outcome = TerminalOffline.create(applicationContext).engine.flush().outcome
        return when (outcome) {
            SyncOutcome.SYNCED, SyncOutcome.AUTH_REQUIRED -> ListenableWorker.Result.success()
            SyncOutcome.OFFLINE, SyncOutcome.RETRY_LATER -> ListenableWorker.Result.retry()
        }
    }
}
