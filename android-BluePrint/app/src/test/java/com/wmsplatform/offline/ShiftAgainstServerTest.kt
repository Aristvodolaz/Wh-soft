package com.wmsplatform.offline

import kotlinx.coroutines.runBlocking
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Runs only when a test server is given:
 * SHIFT_API_URL=http://127.0.0.1:3030/api/v1 SHIFT_TENANT=… SHIFT_ADMIN_EMAIL=… SHIFT_ADMIN_PASSWORD=…
 * gradlew testDebugUnitTest --rerun --tests '*ShiftAgainstServerTest'
 */
class ShiftAgainstServerTest {
    @Test
    fun nineHourShiftOfflineLosesAndDuplicatesNothing() = runBlocking {
        val url = System.getenv("SHIFT_API_URL").orEmpty()
        assumeTrue("SHIFT_API_URL is not set", url.isNotEmpty())
        val server = ShiftServer(url, System.getenv("SHIFT_TENANT"), System.getenv("SHIFT_ADMIN_EMAIL"), System.getenv("SHIFT_ADMIN_PASSWORD"))
        val store = InMemoryLocalStore()
        println(ShiftScenario(server) { store }.play())
    }
}
