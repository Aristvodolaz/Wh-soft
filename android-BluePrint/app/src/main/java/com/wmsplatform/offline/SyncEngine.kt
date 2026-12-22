package com.wmsplatform.offline

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.SyncApi
import com.wmsplatform.api.SyncOperationPayload
import com.wmsplatform.api.SyncOpResult
import com.wmsplatform.data.SessionExpiredException
import com.wmsplatform.api.WorkerTask
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.io.IOException

/** Runs [block] with a valid access token (SessionManager.withValidSession in production). */
interface AuthorizedCall {
    suspend fun <T> run(block: suspend (baseUrl: String, accessToken: String) -> T): T
}

enum class SyncOutcome { SYNCED, RETRY_LATER, OFFLINE, AUTH_REQUIRED }

data class SyncReport(
    val outcome: SyncOutcome,
    val applied: Int,
    val pending: Int,
    val rejected: Int,
    val nextAttemptAt: Long? = null,
)

/**
 * Pushes the outbox to the server in order and pulls the task cache.
 *
 * Rules (mirror `offline_sync.md`): a batch stops at the first op that must be retried, so
 * later ops never reach the server ahead of it; the server dedupes by opId, so resending
 * after a crash is safe; REJECTED ops stay visible to the worker instead of being retried.
 */
class SyncEngine(
    private val store: LocalStore,
    private val api: SyncApi,
    private val auth: AuthorizedCall,
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val random: (Long) -> Long = { bound -> (Math.random() * bound).toLong() },
) {
    private val mutex = Mutex()

    /** Sends everything that is due. Safe to call from UI, WorkManager and on app start. */
    suspend fun flush(): SyncReport = mutex.withLock { flushLocked() }

    /** Refreshes the task cache. Tasks with open local operations keep their local state. */
    suspend fun pullTasks() {
        mutex.withLock {
            val since = store.cursor()
            val keep = store.taskIdsWithOpenOps()
            val seen = HashSet<String>()
            var until: String? = null
            var next: String? = null
            do {
                val page = auth.run { base, token -> api.pull(base, token, since, until, next) }
                for (task in page.tasks) {
                    seen += task.id
                    if (task.id !in keep) store.upsertTask(task)
                }
                until = page.cursor
                next = page.nextCursor
            } while (next != null)
            if (since == null) {
                // A full snapshot lists every active task; anything else cached is stale.
                val stale = store.tasks().map(WorkerTask::id).filter { it !in seen && it !in keep }
                store.deleteTasks(stale)
            }
            store.setCursor(until)
        }
    }

    private suspend fun flushLocked(): SyncReport {
        store.recoverInterrupted()
        var applied = 0
        while (true) {
            val batch = store.pending(MAX_BATCH)
            if (batch.isEmpty()) return report(SyncOutcome.SYNCED, applied)
            val due = batch.first().nextAttemptAt
            val now = clockMs()
            if (due > now) return report(SyncOutcome.RETRY_LATER, applied, nextAttemptAt = due)

            store.markSending(batch.map { it.opId })
            val results: List<SyncOpResult> = try {
                auth.run { base, token ->
                    api.push(base, token, store.deviceId(), batch.map { it.toPayload() })
                }
            } catch (_: SessionExpiredException) {
                store.requeue(batch.map { it.opId })
                return report(SyncOutcome.AUTH_REQUIRED, applied)
            } catch (err: IOException) {
                return transientFailure(batch, "NETWORK", err.message, applied)
            } catch (err: ApiException) {
                val code = err.statusCode
                if (code != null && code >= 500) {
                    return transientFailure(batch, "HTTP_$code", err.message, applied)
                }
                // 4xx: the request body itself is refused. Reject the head op so the queue moves on.
                store.reject(batch.first().opId, "HTTP_${code ?: 0}", err.message ?: "Запрос отклонён")
                store.requeue(batch.drop(1).map { it.opId })
                continue
            }

            val byId = results.associateBy { it.opId }
            var retryAt: Long? = null
            for (op in batch) {
                if (retryAt != null) {
                    store.requeue(listOf(op.opId))
                    continue
                }
                val result = byId[op.opId]
                when (result?.outcome) {
                    "APPLIED", "DUPLICATE" -> {
                        store.complete(op.opId)
                        applied++
                    }
                    "REJECTED" -> store.reject(
                        op.opId,
                        result.errorCode ?: "REJECTED",
                        result.errorMessage ?: "Сервер отклонил операцию",
                    )
                    else -> {
                        // RETRY, IN_FLIGHT or no answer for this op: stop here, keep order.
                        val at = clockMs() + backoffMs(op.attempts, random)
                        store.scheduleRetry(
                            op.opId,
                            at,
                            result?.errorCode ?: result?.outcome ?: "NO_RESULT",
                            result?.errorMessage ?: "Сервер не подтвердил операцию",
                        )
                        retryAt = at
                    }
                }
            }
            if (retryAt != null) return report(SyncOutcome.RETRY_LATER, applied, nextAttemptAt = retryAt)
        }
    }

    private fun transientFailure(batch: List<OutboxOp>, code: String, message: String?, applied: Int): SyncReport {
        val head = batch.first()
        val at = clockMs() + backoffMs(head.attempts, random)
        store.scheduleRetry(head.opId, at, code, message ?: "Нет связи с сервером")
        store.requeue(batch.drop(1).map { it.opId })
        return report(SyncOutcome.OFFLINE, applied, nextAttemptAt = at)
    }

    private fun report(outcome: SyncOutcome, applied: Int, nextAttemptAt: Long? = null): SyncReport {
        val counts = store.counts()
        return SyncReport(outcome, applied, counts.pending, counts.rejected, nextAttemptAt)
    }

    private fun OutboxOp.toPayload() = SyncOperationPayload(opId, type, payloadJson, occurredAt)

    companion object {
        /** Server accepts up to 200 operations per push. */
        const val MAX_BATCH = 200
    }
}
