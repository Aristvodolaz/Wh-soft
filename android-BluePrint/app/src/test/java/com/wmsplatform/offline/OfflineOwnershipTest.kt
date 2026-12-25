package com.wmsplatform.offline

import com.wmsplatform.data.AuthSession
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.fail
import org.junit.Test

class OfflineOwnershipTest {
    private val store = InMemoryLocalStore()

    @Test
    fun ownerKeyNormalizesTheAccountIdentity() {
        val a = session(baseUrl = "https://wms.example/", tenant = "Acme", email = " Ivan@Acme.ru ")
        val b = session(baseUrl = "https://wms.example", tenant = "acme", email = "ivan@acme.ru")
        assertEquals(ownerKey(a), ownerKey(b))
        assertEquals(false, ownerKey(a) == ownerKey(session(email = "petr@acme.ru")))
    }

    @Test
    fun firstSignInKeepsWhatIsAlreadyQueued() {
        store.upsertTask(task("t1", status = "IN_PROGRESS"))
        store.enqueue(NewOp(type = "TASK_START", taskId = "t1", payloadJson = "{}", occurredAt = "x"), 0)

        OfflineOwnership.claim(store, "ivan")

        assertEquals("ivan", store.owner())
        assertEquals(1, store.counts().pending)
        assertEquals(1, store.tasks().size)
    }

    @Test
    fun sameAccountChangesNothing() {
        store.setOwner("ivan")
        store.upsertTask(task("t1"))

        OfflineOwnership.claim(store, "ivan")

        assertEquals(1, store.tasks().size)
    }

    @Test
    fun anotherAccountIsRefusedWhileItsWorkIsUnsent() {
        store.setOwner("ivan")
        store.upsertTask(task("t1", status = "IN_PROGRESS"))
        store.enqueue(NewOp(type = "TASK_START", taskId = "t1", payloadJson = "{}", occurredAt = "x"), 0)

        try {
            OfflineOwnership.claim(store, "petr")
            fail("expected conflict")
        } catch (_: OfflineAccountConflict) {
        }

        assertEquals("ivan", store.owner())
        assertEquals(1, store.counts().pending)
        assertEquals(1, store.tasks().size)
    }

    @Test
    fun anotherAccountIsRefusedWhenTheAppWasKilledDuringSending() {
        store.setOwner("ivan")
        val op = store.enqueue(NewOp(type = "TASK_START", taskId = "t1", payloadJson = "{}", occurredAt = "x"), 0)
        store.markSending(listOf(op.opId))

        try {
            OfflineOwnership.claim(store, "petr")
            fail("expected conflict")
        } catch (_: OfflineAccountConflict) {
        }
        assertEquals("ivan", store.owner())
    }

    @Test
    fun anotherAccountIsRefusedWhileRefusedWorkIsKept() {
        store.setOwner("ivan")
        val op = store.enqueue(NewOp(type = "TASK_START", taskId = "t1", payloadJson = "{}", occurredAt = "x"), 0)
        store.reject(op.opId, "E", "rejected")

        try {
            OfflineOwnership.claim(store, "petr")
            fail("expected conflict")
        } catch (_: OfflineAccountConflict) {
        }
    }

    @Test
    fun anotherAccountGetsAnEmptyCacheAndAFullPullWhenNothingIsOpen() {
        store.setOwner("ivan")
        store.upsertTask(task("t1"))
        store.setCursor("2026-12-21T10:00:00Z")

        OfflineOwnership.claim(store, "petr")

        assertEquals("petr", store.owner())
        assertEquals(0, store.tasks().size)
        assertNull(store.cursor())
    }

    private fun session(
        baseUrl: String = "https://wms.example",
        tenant: String = "acme",
        email: String = "ivan@acme.ru",
    ) = AuthSession(
        baseUrl = baseUrl, tenantSlug = tenant, email = email, accessToken = "a", refreshToken = "r",
        role = "WORKER", expiresAtEpochMs = 0L,
    )
}
