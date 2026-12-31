package com.wmsplatform.ui.designsystem

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.TweenSpec
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.unit.Dp

/** Density set (comfortable, compact, handheld) built from the generated density tokens. */
@Immutable
data class InventumDensity(
    val controlHeight: Dp,
    val controlPaddingX: Dp,
    val rowHeight: Dp,
    val touchTargetMin: Dp,
    val pagePadding: Dp,
    val sectionGap: Dp,
)

object InventumDensities {
    val Comfortable = InventumDensity(
        InventumDensityComfortable.ControlHeight, InventumDensityComfortable.ControlPaddingX, InventumDensityComfortable.RowHeight,
        InventumDensityComfortable.TouchTargetMin, InventumDensityComfortable.PagePadding, InventumDensityComfortable.SectionGap,
    )
    val Compact = InventumDensity(
        InventumDensityCompact.ControlHeight, InventumDensityCompact.ControlPaddingX, InventumDensityCompact.RowHeight,
        InventumDensityCompact.TouchTargetMin, InventumDensityCompact.PagePadding, InventumDensityCompact.SectionGap,
    )
    val Handheld = InventumDensity(
        InventumDensityHandheld.ControlHeight, InventumDensityHandheld.ControlPaddingX, InventumDensityHandheld.RowHeight,
        InventumDensityHandheld.TouchTargetMin, InventumDensityHandheld.PagePadding, InventumDensityHandheld.SectionGap,
    )
}

/** Motion mapping. Compose animations follow the system animator duration scale, so "remove animations" is honoured. */
object InventumMotionSpec {
    private fun bezier(v: FloatArray): Easing = CubicBezierEasing(v[0], v[1], v[2], v[3])

    val Standard: Easing = bezier(InventumMotion.EasingStandard)
    val Entering: Easing = bezier(InventumMotion.EasingEntering)
    val Exiting: Easing = bezier(InventumMotion.EasingExiting)

    fun <T> feedback(): TweenSpec<T> = TweenSpec(InventumMotion.DurationInstantMs, easing = Standard)
    fun <T> transition(): TweenSpec<T> = TweenSpec(InventumMotion.DurationStandardMs, easing = Standard)
}

/** Semantic colours of the active theme. Provided by WmsTheme; defaults to light so previews work without a theme. */
val LocalInventumColors = staticCompositionLocalOf { InventumLightSemanticColors }

/** Handheld is the default density for this app (glove-friendly 56 dp controls). */
val LocalInventumDensity = staticCompositionLocalOf { InventumDensities.Handheld }
