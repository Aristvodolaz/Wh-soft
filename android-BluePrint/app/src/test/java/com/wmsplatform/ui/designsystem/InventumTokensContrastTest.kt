package com.wmsplatform.ui.designsystem

import androidx.compose.ui.graphics.Color
import com.wmsplatform.ui.contrastRatio
import org.junit.Assert.assertTrue
import org.junit.Test

// Checks the generated token outputs against WCAG 2.2 AA thresholds (text 4.5, non-text 3.0).
class InventumTokensContrastTest {

    private fun assertAtLeast(label: String, fg: Color, bg: Color, min: Double) {
        val ratio = contrastRatio(fg, bg)
        assertTrue("$label: ${"%.2f".format(ratio)} < $min", ratio >= min)
    }

    @Test
    fun lightThemeMeetsAa() {
        assertAtLeast("text on canvas", InventumLightColors.TextPrimary, InventumLightColors.Canvas, 4.5)
        assertAtLeast("primary action text", InventumLightColors.ActionPrimaryText, InventumLightColors.ActionPrimaryBackground, 4.5)
        assertAtLeast("destructive action text", InventumLightColors.ActionDestructiveText, InventumLightColors.ActionDestructiveBackground, 4.5)
        assertAtLeast("low stock status", InventumLightColors.InventoryLowText, InventumLightColors.InventoryLowBackground, 4.5)
        assertAtLeast("focus ring on canvas", InventumLightColors.FocusRing, InventumLightColors.Canvas, 3.0)
        assertAtLeast("strong border on surface", InventumLightColors.BorderStrong, InventumLightColors.SurfaceDefault, 3.0)
    }

    @Test
    fun darkThemeMeetsAa() {
        assertAtLeast("text on canvas", InventumDarkColors.TextPrimary, InventumDarkColors.Canvas, 4.5)
        assertAtLeast("primary action text", InventumDarkColors.ActionPrimaryText, InventumDarkColors.ActionPrimaryBackground, 4.5)
        assertAtLeast("destructive action text", InventumDarkColors.ActionDestructiveText, InventumDarkColors.ActionDestructiveBackground, 4.5)
        assertAtLeast("low stock status", InventumDarkColors.InventoryLowText, InventumDarkColors.InventoryLowBackground, 4.5)
        assertAtLeast("focus ring on canvas", InventumDarkColors.FocusRing, InventumDarkColors.Canvas, 3.0)
        assertAtLeast("strong border on surface", InventumDarkColors.BorderStrong, InventumDarkColors.SurfaceDefault, 3.0)
    }
}
