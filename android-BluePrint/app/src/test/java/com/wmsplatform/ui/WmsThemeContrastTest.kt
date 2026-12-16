package com.wmsplatform.ui

import androidx.compose.ui.unit.dp
import org.junit.Assert.assertTrue
import org.junit.Test

class WmsThemeContrastTest {
    @Test
    fun lightHighContrastPaletteMeetsWcagContrastStandards() {
        assertPaletteContrast("LightHighContrast", LightHighContrastPalette)
    }

    @Test
    fun darkHighContrastPaletteMeetsWcagContrastStandards() {
        assertPaletteContrast("DarkHighContrast", DarkHighContrastPalette)
    }

    @Test
    fun warehouseDimensionsMeetGloveFriendlyMinimums() {
        assertTrue(WmsDimens.PrimaryButtonHeight >= 60.dp)
        assertTrue(WmsDimens.SecondaryButtonHeight >= 56.dp)
        assertTrue(WmsDimens.FilterButtonHeight >= 52.dp)
        assertTrue(WmsDimens.KeypadButtonHeight >= 56.dp)
        assertTrue(WmsDimens.BorderWidth >= 2.dp)
    }

    private fun assertPaletteContrast(name: String, palette: WmsColorPalette) {
        val aaaChecks = listOf(
            "onSurface/background" to contrastRatio(palette.onSurface, palette.background),
            "onSurface/surface" to contrastRatio(palette.onSurface, palette.surface),
            "onTopBar/topBar" to contrastRatio(palette.onTopBar, palette.topBar),
        )
        aaaChecks.forEach { (pair, ratio) ->
            assertTrue("$name $pair contrast $ratio must be >= 7.0 (WCAG AAA)", ratio >= 7.0)
        }

        val aaChecks = listOf(
            "onSurfaceMuted/surface" to contrastRatio(palette.onSurfaceMuted, palette.surface),
            "onPrimary/primary" to contrastRatio(palette.onPrimary, palette.primary),
            "onSuccess/success" to contrastRatio(palette.onSuccess, palette.success),
            "onWarning/warning" to contrastRatio(palette.onWarning, palette.warning),
            "onDanger/danger" to contrastRatio(palette.onDanger, palette.danger),
            "onSuccessContainer/successContainer" to contrastRatio(palette.onSuccessContainer, palette.successContainer),
            "onWarningContainer/warningContainer" to contrastRatio(palette.onWarningContainer, palette.warningContainer),
            "onDangerContainer/dangerContainer" to contrastRatio(palette.onDangerContainer, palette.dangerContainer),
            "onInfoContainer/infoContainer" to contrastRatio(palette.onInfoContainer, palette.infoContainer),
        )
        aaChecks.forEach { (pair, ratio) ->
            assertTrue("$name $pair contrast $ratio must be >= 4.5 (WCAG AA)", ratio >= 4.5)
        }
    }
}
