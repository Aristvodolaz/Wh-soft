package com.wmsplatform.api

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class SyncContractTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun pushBodyCarriesPayloadAsObjectAndKeepsOrderAndOpId() {
        val body = json.parseToJsonElement(
            syncPushRequestJson(
                "device-7",
                listOf(
                    SyncOperationPayload("11111111-1111-4111-8111-111111111111", "TASK_START", """{"taskId":"t1"}""", "2026-12-21T10:00:00Z"),
                    SyncOperationPayload("22222222-2222-4222-8222-222222222222", "TASK_COMPLETE", """{"taskId":"t1","notes":"ok"}""", "2026-12-21T10:05:00Z"),
                ),
            ),
        ).jsonObject

        assertEquals("device-7", body.getValue("deviceId").jsonPrimitive.content)
        val ops = body.getValue("operations").jsonArray
        assertEquals(2, ops.size)
        assertEquals("11111111-1111-4111-8111-111111111111", ops[0].jsonObject.getValue("opId").jsonPrimitive.content)
        assertEquals("t1", ops[0].jsonObject.getValue("payload").jsonObject.getValue("taskId").jsonPrimitive.content)
        assertEquals("ok", ops[1].jsonObject.getValue("payload").jsonObject.getValue("notes").jsonPrimitive.content)
        assertEquals("TASK_COMPLETE", ops[1].jsonObject.getValue("type").jsonPrimitive.content)
    }

    @Test
    fun pushResponseParsesWrappedResultsWithErrors() {
        val results = parseSyncPush(
            """{"success":true,"data":{"serverTime":"2026-12-21T10:06:00Z","results":[
                {"opId":"a","outcome":"APPLIED"},
                {"opId":"b","outcome":"REJECTED","error":{"code":"TASK_STATE","message":"Не назначено"}}
            ]}}""",
        )

        assertEquals(listOf("APPLIED", "REJECTED"), results.map { it.outcome })
        assertEquals("TASK_STATE", results[1].errorCode)
        assertEquals("Не назначено", results[1].errorMessage)
    }

    @Test
    fun fullSnapshotPathAsksForActiveSnapshotAndNoCursor() {
        assertEquals("sync/pull?snapshot=true&limit=200", syncPullPath(since = null, until = null, nextCursor = null))
    }

    @Test
    fun deltaPathKeepsSinceUntilAndPaginationCursor() {
        val path = syncPullPath(
            since = "2026-12-20T09:00:00Z",
            until = "2026-12-21T10:00:00Z",
            nextCursor = "2026-12-20T09:30:00Z|abc-def",
        )

        assertTrue(path.startsWith("sync/pull?"))
        assertTrue(path.contains("since=2026-12-20T09%3A00%3A00Z"))
        assertTrue(path.contains("until=2026-12-21T10%3A00%3A00Z"))
        assertTrue(path.contains("afterUpdatedAt=2026-12-20T09%3A30%3A00Z"))
        assertTrue(path.contains("afterId=abc-def"))
        assertFalse(path.contains("snapshot=true"))
    }

    @Test
    fun pullPageMapsTasksAndCursors() {
        val page = parseSyncPull(
            """{"data":{"cursor":"2026-12-21T10:00:00Z","nextCursor":"2026-12-20T09:30:00Z|t9","tasks":[
                {"id":"t1","title":"Приёмка","type":"RECEIVE","status":"ASSIGNED","priority":"NORMAL","quantity":4,"warehouseId":"w1"}
            ],"catalog":{"products":[],"cells":[]}}}""",
        )

        assertEquals("t1", page.tasks.single().id)
        assertEquals(4.0, page.tasks.single().quantity!!, 0.0)
        assertEquals("w1", page.tasks.single().warehouseId)
        assertEquals("2026-12-20T09:30:00Z|t9", page.nextCursor)
    }

    @Test
    fun cachedTaskSurvivesJsonRoundTrip() {
        val task = WorkerTask(
            id = "t1", title = "Отбор", type = "PICK", status = "IN_PROGRESS", priority = "URGENT",
            description = "Зона A", quantity = 2.5, warehouseId = "w1", orderId = "o1",
            fromCellId = "c1", toCellId = null, productId = "p1", dueAt = "2026-12-22T10:00:00Z",
            startedAt = "2026-12-21T10:00:00Z", completedAt = null, notes = "сверено",
            metadata = mapOf("zone" to "A"),
        )

        assertEquals(task, workerTaskFromJson(workerTaskToJson(task)))
    }
}
