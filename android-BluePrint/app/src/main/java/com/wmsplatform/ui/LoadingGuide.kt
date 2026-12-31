package com.wmsplatform.ui

import android.content.Context
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.wmsplatform.data.LoadBox
import com.wmsplatform.data.LoadingPlan
import com.wmsplatform.data.faces
import com.wmsplatform.data.pictureHeight
import com.wmsplatform.data.pictureWidth
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Remembers how many boxes of the current load are in, so the worker does not lose the place when the
 * screen or the app is closed. Kept per task.
 */
class LoadingProgress(context: Context) {
    private val prefs = context.getSharedPreferences("loading_progress", Context.MODE_PRIVATE)

    fun read(taskId: String): Int = prefs.getInt(taskId, 0)

    /** commit, not apply: a terminal that dies right after the tap must not lose the box. False when it is not on the disk. */
    fun write(taskId: String, loaded: Int): Boolean = prefs.edit().putInt(taskId, loaded).commit()
}

/** Step-by-step loading: the picture shows boxes already in and the one to put in now. */
@Composable
fun LoadingGuide(
    plan: LoadingPlan,
    loaded: Int,
    enabled: Boolean,
    onLoadedChange: (Int) -> Unit,
) {
    val palette = LocalWmsColors.current
    val total = plan.boxes.size
    val current = plan.boxes.getOrNull(loaded)

    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (plan.warnings.isNotEmpty()) {
            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = palette.warningContainer,
                border = BorderStroke(WmsDimens.BorderWidth, palette.warning),
                shape = MaterialTheme.shapes.small,
            ) {
                Text(
                    text = "Внимание: " + plan.warnings.joinToString(". "),
                    style = MaterialTheme.typography.bodyMedium,
                    color = palette.onWarningContainer,
                    modifier = Modifier.padding(12.dp),
                )
            }
        }

        Surface(
            modifier = Modifier.fillMaxWidth(),
            color = palette.surface,
            border = BorderStroke(WmsDimens.BorderWidth, palette.border),
            shape = MaterialTheme.shapes.medium,
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                LoadPicture(plan, loaded)
                Column(
                    modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    if (current == null) {
                        Text(
                            text = "Все места загружены: $total",
                            style = MaterialTheme.typography.titleLarge,
                            color = palette.onSurface,
                        )
                    } else {
                        Text(
                            text = "Место ${current.number} из $total, точка маршрута ${current.stop}",
                            style = MaterialTheme.typography.bodyMedium,
                            color = palette.onSurfaceMuted,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(current.name, style = MaterialTheme.typography.titleLarge, color = palette.onSurface)
                        Text(
                            text = "${current.sku}, заказ ${current.order}, ${formatWeight(current.weightKg)} кг",
                            style = MaterialTheme.typography.bodyMedium,
                            color = palette.onSurfaceMuted,
                        )
                        Text(
                            text = current.place,
                            style = MaterialTheme.typography.titleMedium,
                            color = palette.onSurface,
                            fontWeight = FontWeight.Bold,
                        )
                        Text(
                            text = "Вдоль кузова ${current.dx.roundToInt()} см, поперёк ${current.dy.roundToInt()} см, " +
                                "высота ${current.dz.roundToInt()} см",
                            style = MaterialTheme.typography.bodyLarge,
                            color = palette.onSurface,
                        )
                    }
                }
            }
        }

        if (current != null) {
            Button(
                onClick = { onLoadedChange(loaded + 1) },
                enabled = enabled,
                colors = ButtonDefaults.buttonColors(containerColor = palette.primary, contentColor = palette.onPrimary),
                modifier = Modifier.fillMaxWidth().height(WmsDimens.PrimaryButtonHeight),
            ) {
                Text("Место ${current.number} загружено", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            }
        }
        if (loaded > 0) {
            OutlinedButton(
                onClick = { onLoadedChange(loaded - 1) },
                enabled = enabled,
                border = BorderStroke(WmsDimens.BorderWidth, palette.border),
                colors = ButtonDefaults.outlinedButtonColors(containerColor = palette.surface, contentColor = palette.onSurface),
                modifier = Modifier.fillMaxWidth().height(WmsDimens.SecondaryButtonHeight),
            ) {
                Text("Вернуться к месту $loaded", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            }
        }
    }
}

@Composable
private fun LoadPicture(plan: LoadingPlan, loaded: Int) {
    val palette = LocalWmsColors.current
    val shown = remember(plan, loaded) { plan.boxes.take(loaded + 1).sortedBy { it.paint } }
    val label = "Кузов со стороны дверей, загружено мест: $loaded из ${plan.boxes.size}"
    Canvas(
        modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 240.dp, max = 240.dp)
            .semantics { contentDescription = label },
    ) {
        val scale = min(size.width / plan.pictureWidth(), size.height / plan.pictureHeight())
        val left = (size.width - plan.pictureWidth() * scale) / 2
        val line = Stroke(width = 1.dp.toPx())
        fun path(face: List<Pair<Float, Float>>) = Path().apply {
            face.forEachIndexed { i, (px, py) ->
                if (i == 0) moveTo(left + px * scale, py * scale) else lineTo(left + px * scale, py * scale)
            }
            close()
        }

        val floor = plan.faces(0f, 0f, 0f, plan.length, plan.width, 0f)[2]
        drawPath(path(floor), palette.surfaceVariant)
        drawPath(path(floor), palette.border, style = line)
        drawPath(path(plan.faces(0f, 0f, 0f, 0f, plan.width, plan.height)[0]), palette.border, style = line)
        for (box in shown) {
            val fill = if (box.number == loaded + 1) palette.primary else palette.surface
            plan.faces(box.x, box.y, box.z, box.dx, box.dy, box.dz).forEachIndexed { i, face ->
                val shape = path(face)
                drawPath(shape, fill)
                // Shadow on two faces gives the volume; the hue stays the token's.
                drawPath(shape, palette.onSurface.copy(alpha = SHADE[i]))
                drawPath(shape, palette.onSurfaceMuted, style = line)
            }
        }
        val doors = path(plan.faces(0f, 0f, 0f, plan.length, plan.width, plan.height)[0])
        drawPath(
            doors,
            palette.onSurfaceMuted,
            style = Stroke(width = 1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(12f, 8f))),
        )
    }
}

private val SHADE = floatArrayOf(0.08f, 0.18f, 0f)

private fun formatWeight(value: Double): String =
    if (value % 1.0 == 0.0) value.toInt().toString() else value.toString().replace('.', ',')

@Preview(showBackground = true)
@Composable
private fun LoadingGuidePreview() {
    val box = LoadBox(1, "Коробка 60×40", "BOX", "SO-1", 1, 10.0, 0f, 0f, 0f, 60f, 40f, 40f, 0, "На пол, вплотную к передней стенке, вплотную к левому борту")
    WmsTheme(darkHighContrast = false) {
        LoadingGuide(
            plan = LoadingPlan(420f, 210f, 210f, listOf(box, box.copy(number = 2, y = 40f, paint = 1)), emptyList()),
            loaded = 1,
            enabled = true,
            onLoadedChange = {},
        )
    }
}
