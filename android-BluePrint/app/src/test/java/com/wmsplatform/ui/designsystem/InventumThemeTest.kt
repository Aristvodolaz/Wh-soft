package com.wmsplatform.ui.designsystem

import com.wmsplatform.ui.contrastRatio
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class InventumThemeTest {
    @Test
    fun semanticColorsMatchGeneratedTokenObjects() {
        assertEquals(InventumLightColors.ActionPrimaryBackground, InventumLightSemanticColors.actionPrimaryBackground)
        assertEquals(InventumDarkColors.StatusDangerText, InventumDarkSemanticColors.statusDangerText)
        assertEquals(InventumLightColors.ActionPrimaryBackground, inventumLightColorScheme().primary)
        assertEquals(InventumDarkColors.Canvas, inventumDarkColorScheme().background)
    }

    @Test
    fun handheldDensityKeepsGloveFriendlyTargets() {
        assertTrue(InventumDensities.Handheld.touchTargetMin.value >= 56f)
        assertTrue(InventumDensities.Handheld.controlHeight.value >= 56f)
        assertTrue(InventumDensities.Handheld.controlHeight > InventumDensities.Compact.controlHeight)
    }

    @Test
    fun statusAndInventoryPairsMeetAaInBothThemes() {
        for ((name, c) in listOf("light" to InventumLightSemanticColors, "dark" to InventumDarkSemanticColors)) {
            val pairs = listOf(
                "success" to (c.statusSuccessText to c.statusSuccessBackground),
                "warning" to (c.statusWarningText to c.statusWarningBackground),
                "danger" to (c.statusDangerText to c.statusDangerBackground),
                "info" to (c.statusInfoText to c.statusInfoBackground),
                "stock available" to (c.inventoryAvailableText to c.inventoryAvailableBackground),
                "stock low" to (c.inventoryLowText to c.inventoryLowBackground),
                "stock out" to (c.inventoryOutText to c.inventoryOutBackground),
                "text on surface" to (c.textPrimary to c.surfaceDefault),
            )
            for ((label, pair) in pairs) {
                val ratio = contrastRatio(pair.first, pair.second)
                assertTrue("$name $label: $ratio < 4.5", ratio >= 4.5)
            }
        }
    }

    @Test
    fun motionAndOpacityTokensAreExposed() {
        assertEquals(4, InventumMotion.EasingStandard.size)
        assertEquals(0.5f, InventumOpacity.Disabled, 0f)
        assertTrue(InventumMotion.DurationInstantMs < InventumMotion.DurationStandardMs)
    }
}
