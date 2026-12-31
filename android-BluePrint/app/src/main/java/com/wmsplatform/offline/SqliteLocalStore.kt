package com.wmsplatform.offline

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.DatabaseUtils
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import androidx.annotation.VisibleForTesting
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.api.workerTaskFromJson
import com.wmsplatform.api.workerTaskToJson
import java.util.UUID

/**
 * Terminal database on the platform SQLite. Survives process death: a kill during a batch
 * leaves rows SENDING, and [recoverInterrupted] returns them to PENDING on the next start.
 */
/** [fileName] is overridable so instrumented tests use their own file and never touch the terminal database. */
class SqliteLocalStore(context: Context, fileName: String = FILE_NAME) : LocalStore {
    private val helper = Helper(context.applicationContext, fileName)
    private val db: SQLiteDatabase get() = helper.writableDatabase

    private class Helper(context: Context, fileName: String) : SQLiteOpenHelper(context, fileName, null, SCHEMA_VERSION) {
        /**
         * An action shown as done must survive a battery pulled out a second later. Some Android versions switch to WAL
         * with synchronous=NORMAL by themselves, and that mode may lose the last commits on a power cut.
         */
        override fun onConfigure(db: SQLiteDatabase) {
            db.disableWriteAheadLogging()
            db.execSQL("PRAGMA synchronous = FULL")
        }

        override fun onCreate(db: SQLiteDatabase) {
            db.execSQL(
                """
                CREATE TABLE outbox (
                    seq INTEGER PRIMARY KEY AUTOINCREMENT,
                    op_id TEXT NOT NULL UNIQUE,
                    type TEXT NOT NULL,
                    task_id TEXT,
                    payload TEXT NOT NULL,
                    occurred_at TEXT NOT NULL,
                    status TEXT NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0,
                    next_attempt_at INTEGER NOT NULL DEFAULT 0,
                    error_code TEXT,
                    error_message TEXT
                )
                """.trimIndent(),
            )
            db.execSQL("CREATE INDEX outbox_status_seq ON outbox(status, seq)")
            db.execSQL("CREATE TABLE tasks (id TEXT PRIMARY KEY, json TEXT NOT NULL)")
            db.execSQL("CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)")
        }

        override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
            // Version 1 is the first schema; there is nothing to migrate yet.
        }
    }

    @VisibleForTesting
    internal fun pragma(name: String): String = DatabaseUtils.stringForQuery(db, "PRAGMA $name", null)

    override fun <T> transaction(block: () -> T): T {
        db.beginTransaction()
        try {
            val result = block()
            db.setTransactionSuccessful()
            return result
        } finally {
            db.endTransaction()
        }
    }

    override fun enqueue(op: NewOp, nowMs: Long): OutboxOp {
        val values = ContentValues().apply {
            put("op_id", op.opId)
            put("type", op.type)
            put("task_id", op.taskId)
            put("payload", op.payloadJson)
            put("occurred_at", op.occurredAt)
            put("status", OpStatus.PENDING.name)
            put("attempts", 0)
            put("next_attempt_at", 0L)
        }
        // INTEGER PRIMARY KEY AUTOINCREMENT: the rowid is the monotonic seq.
        val seq = db.insertOrThrow("outbox", null, values)
        return OutboxOp(op.opId, seq, op.type, op.taskId, op.payloadJson, op.occurredAt,
            OpStatus.PENDING, 0, 0L, null, null)
    }

    override fun pending(limit: Int): List<OutboxOp> =
        query(
            "SELECT * FROM outbox WHERE status = ? ORDER BY seq ASC LIMIT ?",
            arrayOf(OpStatus.PENDING.name, limit.toString()),
        )

    override fun markSending(opIds: List<String>) = setStatus(opIds, OpStatus.SENDING)

    override fun recoverInterrupted(): Int {
        val values = ContentValues().apply { put("status", OpStatus.PENDING.name) }
        return db.update("outbox", values, "status = ?", arrayOf(OpStatus.SENDING.name))
    }

    override fun complete(opId: String) {
        db.delete("outbox", "op_id = ?", arrayOf(opId))
    }

    override fun reject(opId: String, code: String, message: String) {
        db.execSQL(
            "UPDATE outbox SET status = ?, error_code = ?, error_message = ? WHERE op_id = ?",
            arrayOf(OpStatus.REJECTED.name, code, message, opId),
        )
    }

    override fun scheduleRetry(opId: String, nextAttemptAt: Long, code: String, message: String) {
        db.execSQL(
            "UPDATE outbox SET status = ?, attempts = attempts + 1, next_attempt_at = ?, " +
                "error_code = ?, error_message = ? WHERE op_id = ?",
            arrayOf(OpStatus.PENDING.name, nextAttemptAt, code, message, opId),
        )
    }

    override fun requeue(opIds: List<String>) = setStatus(opIds, OpStatus.PENDING)

    override fun rejected(): List<OutboxOp> =
        query("SELECT * FROM outbox WHERE status = ? ORDER BY seq ASC", arrayOf(OpStatus.REJECTED.name))

    override fun counts(): OutboxCounts {
        val pending = DatabaseUtils.queryNumEntries(db, "outbox", "status <> ?", arrayOf(OpStatus.REJECTED.name))
        val rejected = DatabaseUtils.queryNumEntries(db, "outbox", "status = ?", arrayOf(OpStatus.REJECTED.name))
        return OutboxCounts(pending.toInt(), rejected.toInt())
    }

    override fun taskIdsWithOpenOps(): Set<String> {
        val ids = HashSet<String>()
        db.rawQuery(
            "SELECT DISTINCT task_id FROM outbox WHERE task_id IS NOT NULL AND status IN (?, ?)",
            arrayOf(OpStatus.PENDING.name, OpStatus.SENDING.name),
        ).use { c -> while (c.moveToNext()) ids += c.getString(0) }
        return ids
    }

    override fun tasks(): List<WorkerTask> {
        val out = ArrayList<WorkerTask>()
        db.rawQuery("SELECT json FROM tasks ORDER BY id", null).use { c ->
            while (c.moveToNext()) out += workerTaskFromJson(c.getString(0))
        }
        return out
    }

    override fun upsertTask(task: WorkerTask) {
        db.insertWithOnConflict(
            "tasks", null,
            ContentValues().apply {
                put("id", task.id)
                put("json", workerTaskToJson(task))
            },
            SQLiteDatabase.CONFLICT_REPLACE,
        )
    }

    override fun deleteTasks(ids: Collection<String>) {
        for (id in ids) db.delete("tasks", "id = ?", arrayOf(id))
    }

    override fun cursor(): String? = readMeta(KEY_CURSOR)

    override fun setCursor(cursor: String?) {
        if (cursor == null) {
            db.delete("meta", "k = ?", arrayOf(KEY_CURSOR))
        } else {
            writeMeta(KEY_CURSOR, cursor)
        }
    }

    // Stored in pieces: one row must fit the 2 MB cursor window of Android.
    override fun taskData(): String? = buildString {
        var part = 0
        while (true) append(readMeta(KEY_TASK_DATA + part++) ?: break)
    }.ifEmpty { null }

    override fun setTaskData(json: String?) = transaction {
        db.delete("meta", "k LIKE ?", arrayOf("$KEY_TASK_DATA%"))
        json?.chunked(TASK_DATA_CHUNK)?.forEachIndexed { part, text -> writeMeta(KEY_TASK_DATA + part, text) }
        Unit
    }

    override fun warehouse(): String? = readMeta(KEY_WAREHOUSE)

    override fun setWarehouse(id: String) = writeMeta(KEY_WAREHOUSE, id)

    override fun owner(): String? = readMeta(KEY_OWNER)

    override fun setOwner(owner: String) = writeMeta(KEY_OWNER, owner)

    override fun clearCache() {
        db.delete("tasks", null, null)
        db.delete("meta", "k = ?", arrayOf(KEY_WAREHOUSE))
        setTaskData(null)
        setCursor(null)
    }

    override fun deviceId(): String =
        readMeta(KEY_DEVICE_ID) ?: UUID.randomUUID().toString().also { writeMeta(KEY_DEVICE_ID, it) }

    private fun setStatus(opIds: List<String>, status: OpStatus) {
        val values = ContentValues().apply { put("status", status.name) }
        for (id in opIds) db.update("outbox", values, "op_id = ?", arrayOf(id))
    }

    private fun readMeta(key: String): String? =
        db.rawQuery("SELECT v FROM meta WHERE k = ?", arrayOf(key)).use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }

    private fun writeMeta(key: String, value: String) {
        db.insertWithOnConflict(
            "meta", null,
            ContentValues().apply { put("k", key); put("v", value) },
            SQLiteDatabase.CONFLICT_REPLACE,
        )
    }

    private fun query(sql: String, args: Array<String>): List<OutboxOp> {
        val out = ArrayList<OutboxOp>()
        db.rawQuery(sql, args).use { c -> while (c.moveToNext()) out += c.toOp() }
        return out
    }

    private fun Cursor.toOp(): OutboxOp {
        fun str(col: String): String? = getString(getColumnIndexOrThrow(col))
        fun long(col: String): Long = getLong(getColumnIndexOrThrow(col))
        return OutboxOp(
            opId = str("op_id")!!,
            seq = long("seq"),
            type = str("type")!!,
            taskId = str("task_id"),
            payloadJson = str("payload")!!,
            occurredAt = str("occurred_at")!!,
            status = OpStatus.valueOf(str("status")!!),
            attempts = long("attempts").toInt(),
            nextAttemptAt = long("next_attempt_at"),
            errorCode = str("error_code"),
            errorMessage = str("error_message"),
        )
    }

    private companion object {
        const val FILE_NAME = "wms_terminal.db"
        const val SCHEMA_VERSION = 1
        const val KEY_CURSOR = "tasks_cursor"
        const val KEY_OWNER = "owner"
        const val KEY_WAREHOUSE = "warehouse"
        const val KEY_TASK_DATA = "task_data_"
        const val TASK_DATA_CHUNK = 256_000
        const val KEY_DEVICE_ID = "device_id"
    }
}
