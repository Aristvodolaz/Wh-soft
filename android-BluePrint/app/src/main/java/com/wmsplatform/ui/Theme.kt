package com.wmsplatform.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.wmsplatform.ui.designsystem.InventumDarkSemanticColors
import com.wmsplatform.ui.designsystem.InventumDensities
import com.wmsplatform.ui.designsystem.InventumLightSemanticColors
import com.wmsplatform.ui.designsystem.InventumShapes
import com.wmsplatform.ui.designsystem.LocalInventumColors
import com.wmsplatform.ui.designsystem.LocalInventumDensity
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow

/** High-contrast semantic palette for warehouse terminals (daylight and dim aisle modes). */
@Immutable
data class WmsColorPalette(
    val background: Color,
    val surface: Color,
    val surfaceVariant: Color,
    val onSurface: Color,
    val onSurfaceMuted: Color,
    val border: Color,
    val primary: Color,
    val onPrimary: Color,
    val topBar: Color,
    val onTopBar: Color,
    val success: Color,
    val onSuccess: Color,
    val successContainer: Color,
    val onSuccessContainer: Color,
    val warning: Color,
    val onWarning: Color,
    val warningContainer: Color,
    val onWarningContainer: Color,
    val danger: Color,
    val onDanger: Color,
    val dangerContainer: Color,
    val onDangerContainer: Color,
    val infoContainer: Color,
    val onInfoContainer: Color,
)

/** Glove-friendly warehouse ergonomics dimensions (all interactive targets >= 52.dp). */
object WmsDimens {
    val PrimaryButtonHeight = 64.dp
    val SecondaryButtonHeight = 56.dp
    val FilterButtonHeight = 52.dp
    val KeypadButtonHeight = 60.dp
    val BorderWidth = 2.dp
    val ScreenPadding = 16.dp
}

val LightHighContrastPalette = WmsColorPalette(
    background = Color(0xFFF1F5F9),
    surface = Color(0xFFFFFFFF),
    surfaceVariant = Color(0xFFE2E8F0),
    onSurface = Color(0xFF020617),
    onSurfaceMuted = Color(0xFF334155),
    border = Color(0xFF334155),
    primary = Color(0xFF1D4ED8),
    onPrimary = Color(0xFFFFFFFF),
    topBar = Color(0xFF1E3A8A),
    onTopBar = Color(0xFFFFFFFF),
    success = Color(0xFF15803D),
    onSuccess = Color(0xFFFFFFFF),
    successContainer = Color(0xFFDCFCE7),
    onSuccessContainer = Color(0xFF14532D),
    warning = Color(0xFFB45309),
    onWarning = Color(0xFFFFFFFF),
    warningContainer = Color(0xFFFEF3C7),
    onWarningContainer = Color(0xFF78350F),
    danger = Color(0xFFB91C1C),
    onDanger = Color(0xFFFFFFFF),
    dangerContainer = Color(0xFFFEE2E2),
    onDangerContainer = Color(0xFF7F1D1D),
    infoContainer = Color(0xFFDBEAFE),
    onInfoContainer = Color(0xFF1E3A8A),
)

val DarkHighContrastPalette = WmsColorPalette(
    background = Color(0xFF090D16),
    surface = Color(0xFF111827),
    surfaceVariant = Color(0xFF1F2937),
    onSurface = Color(0xFFFFFFFF),
    onSurfaceMuted = Color(0xFFCBD5E1),
    border = Color(0xFF94A3B8),
    primary = Color(0xFF60A5FA),
    onPrimary = Color(0xFF020617),
    topBar = Color(0xFF0F172A),
    onTopBar = Color(0xFFFFFFFF),
    success = Color(0xFF4ADE80),
    onSuccess = Color(0xFF052E16),
    successContainer = Color(0xFF052E16),
    onSuccessContainer = Color(0xFFBBF7D0),
    warning = Color(0xFFFBBF24),
    onWarning = Color(0xFF1C1002),
    warningContainer = Color(0xFF451A03),
    onWarningContainer = Color(0xFFFEF08A),
    danger = Color(0xFFF87171),
    onDanger = Color(0xFF1F0505),
    dangerContainer = Color(0xFF450A0A),
    onDangerContainer = Color(0xFFFECACA),
    infoContainer = Color(0xFF172554),
    onInfoContainer = Color(0xFFDBEAFE),
)

val LocalWmsColors = staticCompositionLocalOf { LightHighContrastPalette }

private val WmsTypography = Typography(
    headlineLarge = TextStyle(
        fontSize = 28.sp,
        lineHeight = 34.sp,
        fontWeight = FontWeight.Bold,
    ),
    titleLarge = TextStyle(
        fontSize = 22.sp,
        lineHeight = 28.sp,
        fontWeight = FontWeight.Bold,
    ),
    titleMedium = TextStyle(
        fontSize = 18.sp,
        lineHeight = 24.sp,
        fontWeight = FontWeight.SemiBold,
    ),
    bodyLarge = TextStyle(
        fontSize = 16.sp,
        lineHeight = 22.sp,
        fontWeight = FontWeight.Normal,
    ),
    bodyMedium = TextStyle(
        fontSize = 15.sp,
        lineHeight = 21.sp,
        fontWeight = FontWeight.Normal,
    ),
    bodySmall = TextStyle(
        fontSize = 14.sp,
        lineHeight = 19.sp,
        fontWeight = FontWeight.Normal,
    ),
    labelLarge = TextStyle(
        fontSize = 15.sp,
        lineHeight = 20.sp,
        fontWeight = FontWeight.SemiBold,
    ),
    labelMedium = TextStyle(
        fontSize = 14.sp,
        lineHeight = 18.sp,
        fontWeight = FontWeight.Bold,
    ),
)

/** Warehouse high-contrast theme with daylight and dark-aisle modes and large typography. */
@Composable
fun WmsTheme(
    darkHighContrast: Boolean = false,
    content: @Composable () -> Unit,
) {
    val palette = if (darkHighContrast) DarkHighContrastPalette else LightHighContrastPalette
    val colorScheme = if (darkHighContrast) {
        darkColorScheme(
            primary = palette.primary,
            onPrimary = palette.onPrimary,
            background = palette.background,
            surface = palette.surface,
            surfaceVariant = palette.surfaceVariant,
            onBackground = palette.onSurface,
            onSurface = palette.onSurface,
            onSurfaceVariant = palette.onSurfaceMuted,
            error = palette.danger,
            onError = palette.onDanger,
            outline = palette.border,
        )
    } else {
        lightColorScheme(
            primary = palette.primary,
            onPrimary = palette.onPrimary,
            background = palette.background,
            surface = palette.surface,
            surfaceVariant = palette.surfaceVariant,
            onBackground = palette.onSurface,
            onSurface = palette.onSurface,
            onSurfaceVariant = palette.onSurfaceMuted,
            error = palette.danger,
            onError = palette.onDanger,
            outline = palette.border,
        )
    }

    // Generated tokens: semantic colours, handheld density and shapes. The Material colour scheme and typography stay on the
    // warehouse high-contrast palette until the owner approves the palette change (docs/design-system/BLOCKERS.md item 7).
    CompositionLocalProvider(
        LocalWmsColors provides palette,
        LocalInventumColors provides if (darkHighContrast) InventumDarkSemanticColors else InventumLightSemanticColors,
        LocalInventumDensity provides InventumDensities.Handheld,
    ) {
        MaterialTheme(
            colorScheme = colorScheme,
            typography = WmsTypography,
            shapes = InventumShapes,
            content = content,
        )
    }
}

/** Pure Kotlin ARGB extraction so WCAG contrast checks run on the JVM without Android stubs. */
fun Color.toArgbPure(): Int {
    val a = (alpha * 255.0f + 0.5f).toInt().coerceIn(0, 255)
    val r = (red * 255.0f + 0.5f).toInt().coerceIn(0, 255)
    val g = (green * 255.0f + 0.5f).toInt().coerceIn(0, 255)
    val b = (blue * 255.0f + 0.5f).toInt().coerceIn(0, 255)
    return (a shl 24) or (r shl 16) or (g shl 8) or b
}

/** WCAG 2.1 relative luminance for an sRGB color. */
fun relativeLuminance(argb: Int): Double {
    fun linearize(channel: Int): Double {
        val srgb = channel / 255.0
        return if (srgb <= 0.03928) srgb / 12.92 else ((srgb + 0.055) / 1.055).pow(2.4)
    }
    val r = linearize((argb shr 16) and 0xFF)
    val g = linearize((argb shr 8) and 0xFF)
    val b = linearize(argb and 0xFF)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** WCAG 2.1 contrast ratio between foreground and background colors (range 1.0..21.0). */
fun contrastRatio(fg: Color, bg: Color): Double {
    val l1 = relativeLuminance(fg.toArgbPure())
    val l2 = relativeLuminance(bg.toArgbPure())
    val lighter = max(l1, l2)
    val darker = min(l1, l2)
    return (lighter + 0.05) / (darker + 0.05)
}
