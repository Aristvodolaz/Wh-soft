package com.wmsplatform.data

import com.wmsplatform.api.mapTask
import com.wmsplatform.api.workerTaskFromJson
import com.wmsplatform.api.workerTaskToJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

class LoadingPlanTest {
    private fun task(plan: String) = mapTask(
        """{"success":true,"data":{"id":"t1","title":"Погрузка","type":"LOAD","status":"IN_PROGRESS","priority":"NORMAL",
           "warehouseId":"w1","metadata":{"vehicleId":"v1","orderIds":["o1"],"loadingPlan":$plan}}}""",
    )

    private val plan = """{"vehicle":{"name":"Газель","plate":null,"length":400,"width":200,"height":200},
        "steps":[{"n":1,"name":"Коробка","sku":"BOX","order":"SO-1","stop":2,"weightKg":10.5,"x":0,"y":0,"z":0,
        "dx":60,"dy":40,"dz":30,"on":null,"paint":0,"place":"На пол"}],
        "volumePct":1,"payloadPct":1,"weightKg":10.5,"cog":{"x":30,"y":20},"warnings":["Проверьте оси"]}"""

    @Test
    fun schemeSurvivesTheLocalCacheSoLoadingWorksOffline() {
        val cached = workerTaskFromJson(workerTaskToJson(task(plan)))
        val read = loadingPlanOf(cached)!!
        assertEquals(400f, read.length)
        assertEquals(listOf("Проверьте оси"), read.warnings)
        val box = read.boxes.single()
        assertEquals("На пол", box.place)
        assertEquals(10.5, box.weightKg, 0.0)
        assertEquals(2, box.stop)
    }

    @Test
    fun brokenOrMissingSchemeFallsBackToTheChecklist() {
        assertNull(loadingPlanOf(task("null")))
        assertNull(loadingPlanOf(task("""{"steps":[]}""")))
        val broken = task(plan.replace("\"dx\":60,", ""))
        assertNull(loadingPlanOf(broken))
        assertNotNull("the worker is told that the scheme is lost", loadingPlanProblem(broken))
        for (wrongShape in listOf("[1,2]", "\"\"", "\"text\"", "7")) {
            val cached = workerTaskFromJson(workerTaskToJson(task(wrongShape)))
            assertNotNull("a scheme that came as $wrongShape", loadingPlanProblem(cached))
        }
        assertNull(loadingPlanProblem(task("null")))
        assertNull(loadingPlanProblem(task(plan)))
    }

    @Test
    fun pictureKeepsDoorsNearAndTheWholeBodyInside() {
        val read = loadingPlanOf(task(plan))!!
        assertEquals(0f to read.pictureHeight(), read.project(read.length, 0f, 0f))
        val (x, y) = read.project(0f, read.width, read.height)
        assertEquals(read.pictureWidth(), x, 0.01f)
        assertEquals(0f, y, 0.01f)
    }
}
