package com.wmsplatform.offline

import com.wmsplatform.api.WorkerTask
import java.util.UUID
import kotlin.math.min

/** Lifecycle of one outbox row. REJECTED rows stay until a supervisor or a pull clears them. */
enum class OpStatus { PENDING, SENDING, REJECTED }

/** A queued operation. [seq] is the monotonic order; [opId] is the idempotency key, fixed at enqueue time. */
data class OutboxOp(
    val opId: String,
    val seq: Long,
    val type: String,
    val taskId: String?,
    val payloadJson: String,
    val occurredAt: String,
    val status: OpStatus,
    val attempts: Int,
    val nextAttemptAt: Long,
    val errorCode: String?,
    val errorMessage: String?,
)

data class NewOp(
    val type: String,
    val taskId: String?,
    val payloadJson: String,
    val occurredAt: String,
    val opId: String = UUID.randomUUID().toString(),
)

data class OutboxCounts(val pending: Int, val rejected: Int)

/**
 * Persistent storage for the terminal: task cache, outbox and sync metadata.
 * Every call that changes state runs in its own transaction; [transaction] groups several.
 */
interface LocalStore {
    fun <T> transaction(block: () -> T): T

    fun enqueue(op: NewOp, nowMs: Long): OutboxOp

    /** PENDING rows in seq order, at most [limit]. */
    fun pending(limit: Int): List<OutboxOp>

    fun markSending(opIds: List<String>)

    /** After a crash or kill: rows stuck in SENDING go back to PENDING. Returns how many. */
    fun recoverInterrupted(): Int

    /** Server applied or deduped the op: the row is removed. */
    fun complete(opId: String)

    fun reject(opId: String, code: String, message: String)

    /** Transient failure: back to PENDING, attempts + 1, not sent before [nextAttemptAt]. */
    fun scheduleRetry(opId: String, nextAttemptAt: Long, code: String, message: String)

    /** Back to PENDING without counting an attempt (the batch stopped before this op). */
    fun requeue(opIds: List<String>)

    fun rejected(): List<OutboxOp>

    fun counts(): OutboxCounts

    /** Task ids that still have PENDING or SENDING operations; a pull must not overwrite them. */
    fun taskIdsWithOpenOps(): Set<String>

    fun tasks(): List<WorkerTask>

    fun upsertTask(task: WorkerTask)

    fun deleteTasks(ids: Collection<String>)

    /** Codes and stock for offline scans (the server's taskData JSON), or null before the first pull. */
    fun taskData(): String?

    fun setTaskData(json: String?)

    fun cursor(): String?

    fun setCursor(cursor: String?)

    /** Where the worker had tasks last: free tasks are taken there, even when the list is empty now. */
    fun warehouse(): String?

    fun setWarehouse(id: String)

    /** The account these offline rows belong to (see ownerKey), or null before the first sign-in. */
    fun owner(): String?

    fun setOwner(owner: String)

    /** Drops cached tasks, task data, the warehouse and the pull cursor. Queued operations are kept. */
    fun clearCache()

    fun deviceId(): String
}

/** Exponential backoff with jitter: d = min(20 s, 2 s * 2^attempts), delay in [d/2, d]. The cap keeps reconnect-to-sync under 30 s. */
fun backoffMs(attempts: Int, random: (Long) -> Long): Long {
    val exp = min(attempts, 20)
    val d = min(MAX_BACKOFF_MS, BASE_BACKOFF_MS shl exp)
    return d / 2 + random(d / 2 + 1)
}

const val BASE_BACKOFF_MS = 2_000L
const val MAX_BACKOFF_MS = 20_000L
