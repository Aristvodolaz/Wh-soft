package com.wmsplatform.data

import com.wmsplatform.api.WorkerTask
import com.wmsplatform.api.optionalDouble
import com.wmsplatform.api.optionalString
import com.wmsplatform.api.string
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** Key of the loading scheme in the task metadata; the value is kept as JSON text. */
const val LOADING_PLAN_KEY = "loadingPlan"

/** One box in loading order. Sizes are in cm: x from the front wall, y from the left side seen from the doors. */
data class LoadBox(
    val number: Int,
    val name: String,
    val sku: String,
    val order: String,
    val stop: Int,
    val weightKg: Double,
    val x: Float,
    val y: Float,
    val z: Float,
    val dx: Float,
    val dy: Float,
    val dz: Float,
    /** Drawing order for the view from the doors: a later box covers an earlier one. */
    val paint: Int,
    val place: String,
)

data class LoadingPlan(
    val length: Float,
    val width: Float,
    val height: Float,
    val boxes: List<LoadBox>,
    val warnings: List<String>,
)

/** The scheme of a LOAD task; null when there is none or it cannot be read, see [loadingPlanProblem]. */
fun loadingPlanOf(task: WorkerTask): LoadingPlan? {
    val text = task.metadata[LOADING_PLAN_KEY] ?: return null
    return runCatching {
        val root = Json.parseToJsonElement(text).jsonObject
        val vehicle = root.getValue("vehicle").jsonObject
        LoadingPlan(
            length = vehicle.size("length"),
            width = vehicle.size("width"),
            height = vehicle.size("height"),
            boxes = root.getValue("steps").jsonArray.map { element ->
                val step = element.jsonObject
                LoadBox(
                    number = step.size("n").toInt(),
                    name = step.string("name"),
                    sku = step.string("sku"),
                    order = step.string("order"),
                    stop = step.size("stop").toInt(),
                    weightKg = step.size("weightKg").toDouble(),
                    x = step.size("x"),
                    y = step.size("y"),
                    z = step.size("z"),
                    dx = step.size("dx"),
                    dy = step.size("dy"),
                    dz = step.size("dz"),
                    paint = step.size("paint").toInt(),
                    place = step.optionalString("place") ?: error("place"),
                )
            },
            warnings = root["warnings"]?.jsonArray?.mapNotNull { it.jsonPrimitive.contentOrNull }.orEmpty(),
        ).takeIf { it.boxes.isNotEmpty() }
    }.getOrNull()
}

/** The server did send a scheme, but it cannot be shown. Such a load cannot be finished: nobody can tell that every box is in. */
fun loadingPlanProblem(task: WorkerTask): String? =
    if (LOADING_PLAN_KEY in task.metadata && loadingPlanOf(task) == null) {
        "Схема погрузки не читается. Не грузите по памяти: нажмите «Обновить». Если не поможет, руководитель должен отменить задание и рассчитать погрузку заново"
    } else {
        null
    }

private fun JsonObject.size(key: String): Float = optionalDouble(key)?.toFloat() ?: error(key)

/** Shift on the picture, right and up, for one centimetre of depth. */
private const val DEPTH = 0.35f

/** Picture size in cm for the vehicle body. */
fun LoadingPlan.pictureWidth(): Float = width + length * DEPTH
fun LoadingPlan.pictureHeight(): Float = height + length * DEPTH

/** Point of the body on the picture: the doors are nearest, the front wall goes right and up. */
fun LoadingPlan.project(x: Float, y: Float, z: Float): Pair<Float, Float> {
    val depth = (length - x) * DEPTH
    return (y + depth) to (pictureHeight() - z - depth)
}

/** Visible faces: towards the doors, the right side, the top. Each is four points in drawing order. */
fun LoadingPlan.faces(x: Float, y: Float, z: Float, dx: Float, dy: Float, dz: Float): List<List<Pair<Float, Float>>> = listOf(
    listOf(project(x + dx, y, z), project(x + dx, y + dy, z), project(x + dx, y + dy, z + dz), project(x + dx, y, z + dz)),
    listOf(project(x, y + dy, z), project(x + dx, y + dy, z), project(x + dx, y + dy, z + dz), project(x, y + dy, z + dz)),
    listOf(project(x, y, z + dz), project(x + dx, y, z + dz), project(x + dx, y + dy, z + dz), project(x, y + dy, z + dz)),
)
