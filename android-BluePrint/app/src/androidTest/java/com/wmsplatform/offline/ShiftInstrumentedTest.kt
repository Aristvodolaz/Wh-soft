package com.wmsplatform.offline

import android.util.Log
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * The same shift on a device, with the real SQLite file reopened on every restart. Needs a test server:
 * -Pandroid.testInstrumentationRunnerArguments.shiftApiUrl=http://10.0.2.2:3030/api/v1 (and shiftTenant,
 * shiftAdminEmail, shiftAdminPassword). Skipped without it.
 */
@RunWith(AndroidJUnit4::class)
class ShiftInstrumentedTest {
    @Test
    fun nineHourShiftOfflineLosesAndDuplicatesNothing() = runBlocking {
        val args = InstrumentationRegistry.getArguments()
        val url = args.getString("shiftApiUrl").orEmpty()
        assumeTrue("shiftApiUrl is not set", url.isNotEmpty())
        val server = ShiftServer(
            url,
            args.getString("shiftTenant")!!,
            args.getString("shiftAdminEmail")!!,
            args.getString("shiftAdminPassword")!!,
        )
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val file = "wms_shift_${System.nanoTime()}.db"
        try {
            Log.i("Shift", ShiftScenario(server) { SqliteLocalStore(context, file) }.play())
        } finally {
            context.deleteDatabase(file)
        }
        Unit
    }
}
