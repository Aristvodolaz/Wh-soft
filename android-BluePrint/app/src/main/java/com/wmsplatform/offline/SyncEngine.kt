package com.wmsplatform.offline

import com.wmsplatform.api.ApiException
import com.wmsplatform.api.SyncApi
import com.wmsplatform.api.SyncOperationPayload
import com.wmsplatform.api.SyncOpResult
import com.wmsplatform.data.SessionExpiredException
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.api.taskDataHash
import com.wmsplatform.api.textForWorker
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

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

    /**
     * Sends everything that is due. Safe to call from UI, WorkManager and on app start.
     * [force] ignores the backoff delay: used by the periodic sync, which paces itself.
     */
    suspend fun flush(force: Boolean = false): SyncReport = mutex.withLock { flushLocked(force) }

    /** Refreshes the task cache. Tasks with open local operations keep their local state. */
    suspend fun pullTasks() {
        mutex.withLock {
            val since = store.cursor()
            val seen = HashSet<String>()
            var until: String? = null
            val savedHash = taskDataHash(store.taskData())
            var taskData: String? = null
            var next: String? = null
            do {
                val page = auth.run { base, token -> api.pull(base, token, since, until, next, savedHash) }
                // Checked at write time: the worker may act on a task while the request is in flight.
                store.transaction {
                    val keep = store.taskIdsWithOpenOps()
                    for (task in page.tasks) {
                        seen += task.id
                        if (task.id !in keep) store.upsertTask(task)
                    }
                }
                until = page.cursor
                taskData = page.taskData
                next = page.nextCursor
            } while (next != null)
            if (since == null) {
                // A full snapshot lists every active task; anything else cached is stale.
                store.transaction {
                    val keep = store.taskIdsWithOpenOps()
                    store.deleteTasks(store.tasks().map(WorkerTask::id).filter { it !in seen && it !in keep })
                }
            }
            // Replaces the previous copy. The server sends it only when it differs from the saved one.
            if (taskData != null) store.setTaskData(taskData)
            store.setCursor(until)
        }
    }

    private suspend fun flushLocked(force: Boolean): SyncReport {
        store.recoverInterrupted()
        var applied = 0
        while (true) {
            val batch = store.pending(MAX_BATCH)
            if (batch.isEmpty()) return report(SyncOutcome.SYNCED, applied)
            val due = batch.first().nextAttemptAt
            val now = clockMs()
            if (!force && due > now) return report(SyncOutcome.RETRY_LATER, applied, nextAttemptAt = due)

            store.markSending(batch.map { it.opId })
            val results: List<SyncOpResult> = try {
                auth.run { base, token ->
                    api.push(base, token, store.deviceId(), batch.map { it.toPayload() })
                }
            } catch (_: SessionExpiredException) {
                store.requeue(batch.map { it.opId })
                return report(SyncOutcome.AUTH_REQUIRED, applied)
            } catch (cancelled: CancellationException) {
                store.requeue(batch.map { it.opId })
                throw cancelled
            } catch (err: ApiException) {
                val code = err.statusCode
                // Only a refused request body is final. 403, 404, 429 and the like must not drop queued work.
                if (code !in BAD_BODY_CODES) {
                    return transientFailure(batch, code?.let { "HTTP_$it" } ?: "BAD_RESPONSE", err.message, applied)
                }
                reject(batch.first(), "HTTP_$code", textForWorker(err.message, "Сервер отклонил действие. Сообщите руководителю"))
                store.requeue(batch.drop(1).map { it.opId })
                continue
            } catch (err: Exception) {
                // No network, or an answer that is not ours (captive portal page).
                return transientFailure(batch, "NETWORK", err.message, applied)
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
                    "REJECTED" -> reject(
                        op,
                        result.errorCode ?: "REJECTED",
                        textForWorker(result.errorMessage, "Сервер отклонил действие. Сообщите руководителю"),
                    )
                    else -> {
                        // RETRY, IN_FLIGHT or no answer for this op: stop here, keep order.
                        val at = clockMs() + backoffMs(op.attempts, random)
                        store.scheduleRetry(
                            op.opId,
                            at,
                            result?.errorCode ?: result?.outcome ?: "NO_RESULT",
                            textForWorker(result?.errorMessage, "Сервер пока не принял действие. Отправим ещё раз"),
                        )
                        retryAt = at
                    }
                }
            }
            if (retryAt != null) return report(SyncOutcome.RETRY_LATER, applied, nextAttemptAt = retryAt)
        }
    }

    /**
     * A refusal leaves the server row unchanged, so a delta pull would never bring it back.
     * Dropping the cursor makes the next pull a full snapshot that overwrites the optimistic state.
     */
    private fun reject(op: OutboxOp, code: String, message: String) = store.transaction {
        store.reject(op.opId, code, message)
        store.setCursor(null)
    }

    private fun transientFailure(batch: List<OutboxOp>, code: String, message: String?, applied: Int): SyncReport {
        val head = batch.first()
        val at = clockMs() + backoffMs(head.attempts, random)
        store.scheduleRetry(head.opId, at, code, textForWorker(message, "Нет связи с сервером"))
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
        const val MAX_BATCH = 50 // the server reads bodies up to 100 KB
        private val BAD_BODY_CODES = setOf(400, 413, 422)
    }
}
