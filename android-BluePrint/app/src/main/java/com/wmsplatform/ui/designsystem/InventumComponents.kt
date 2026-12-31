package com.wmsplatform.ui.designsystem

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp

// Small, stateless building blocks. Colours come from LocalInventumColors, sizes from LocalInventumDensity,
// so every control follows the active theme and density tokens. No scanner or business logic lives here.

enum class InventumButtonVariant { Primary, Secondary, Destructive }

@Composable
fun InventumButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    variant: InventumButtonVariant = InventumButtonVariant.Primary,
    enabled: Boolean = true,
    loading: Boolean = false,
    loadingLabel: String = "",
) {
    val c = LocalInventumColors.current
    val d = LocalInventumDensity.current
    val shape = RoundedCornerShape(InventumDimens.ComponentButtonRadius)
    val active = enabled && !loading
    val size = Modifier.heightIn(min = d.controlHeight).semantics { if (loading) stateDescription = loadingLabel.ifEmpty { text } }
    val content: @Composable () -> Unit = {
        if (loading) {
            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = LocalInventumContentColor(variant, c))
            Spacer(Modifier.width(InventumDimens.ComponentButtonGap))
        }
        Text(text, fontWeight = FontWeight(InventumType.LabelWeight), fontSize = InventumType.LabelSize)
    }
    val padding = PaddingValues(horizontal = d.controlPaddingX)
    when (variant) {
        InventumButtonVariant.Secondary -> OutlinedButton(
            onClick = onClick, enabled = active, modifier = modifier.then(size), shape = shape, contentPadding = padding,
            border = BorderStroke(InventumDimens.BorderWidthStrong, if (active) c.actionSecondaryBorder else c.borderDefault),
            colors = ButtonDefaults.outlinedButtonColors(
                containerColor = c.actionSecondaryBackground, contentColor = c.actionSecondaryText,
                disabledContainerColor = c.actionDisabledBackground, disabledContentColor = c.textDisabled,
            ),
        ) { content() }
        else -> Button(
            onClick = onClick, enabled = active, modifier = modifier.then(size), shape = shape, contentPadding = padding,
            colors = ButtonDefaults.buttonColors(
                containerColor = if (variant == InventumButtonVariant.Primary) c.actionPrimaryBackground else c.actionDestructiveBackground,
                contentColor = if (variant == InventumButtonVariant.Primary) c.actionPrimaryText else c.actionDestructiveText,
                disabledContainerColor = c.actionDisabledBackground, disabledContentColor = c.textDisabled,
            ),
        ) { content() }
    }
}

private fun LocalInventumContentColor(variant: InventumButtonVariant, c: InventumColors): Color = when (variant) {
    InventumButtonVariant.Primary -> c.actionPrimaryText
    InventumButtonVariant.Destructive -> c.actionDestructiveText
    InventumButtonVariant.Secondary -> c.actionSecondaryText
}

@Composable
fun InventumTextField(
    value: String,
    onValueChange: (String) -> Unit,
    label: String,
    modifier: Modifier = Modifier,
    error: String? = null,
    helper: String? = null,
    enabled: Boolean = true,
    singleLine: Boolean = true,
) {
    val c = LocalInventumColors.current
    val d = LocalInventumDensity.current
    val supporting = error ?: helper
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        modifier = modifier.heightIn(min = d.controlHeight),
        enabled = enabled,
        singleLine = singleLine,
        isError = error != null,
        label = { Text(label) },
        // The error is text, never colour alone.
        supportingText = supporting?.let { { Text(if (error != null) "Ошибка: $it" else it) } },
        shape = RoundedCornerShape(InventumDimens.ComponentInputRadius),
        colors = OutlinedTextFieldDefaults.colors(
            focusedTextColor = c.textPrimary, unfocusedTextColor = c.textPrimary, disabledTextColor = c.textDisabled,
            focusedBorderColor = c.focusRing, unfocusedBorderColor = c.borderStrong, errorBorderColor = c.statusDangerText,
            focusedLabelColor = c.textSecondary, unfocusedLabelColor = c.textSecondary, errorLabelColor = c.statusDangerText,
            errorSupportingTextColor = c.statusDangerText, focusedSupportingTextColor = c.textSecondary, unfocusedSupportingTextColor = c.textSecondary,
            focusedContainerColor = c.surfaceDefault, unfocusedContainerColor = c.surfaceDefault, errorContainerColor = c.surfaceDefault,
        ),
    )
}

enum class InventumTone { Success, Warning, Danger, Info, Neutral }

/** Status text with a glyph. The glyph and the label both carry the meaning; colour only reinforces it. */
@Composable
fun StatusBadge(label: String, tone: InventumTone, modifier: Modifier = Modifier) {
    val c = LocalInventumColors.current
    val (fg, bg, glyph) = when (tone) {
        InventumTone.Success -> Triple(c.statusSuccessText, c.statusSuccessBackground, "✓")
        InventumTone.Warning -> Triple(c.statusWarningText, c.statusWarningBackground, "!")
        InventumTone.Danger -> Triple(c.statusDangerText, c.statusDangerBackground, "✕")
        InventumTone.Info -> Triple(c.statusInfoText, c.statusInfoBackground, "i")
        InventumTone.Neutral -> Triple(c.textSecondary, c.surfaceSunken, "•")
    }
    Row(
        modifier.background(bg, RoundedCornerShape(InventumDimens.ComponentBadgeRadius))
            .padding(horizontal = InventumDimens.ComponentBadgePaddingX, vertical = InventumDimens.Space1),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(glyph, color = fg, fontWeight = FontWeight.Bold, fontSize = InventumType.CaptionSize)
        Spacer(Modifier.width(InventumDimens.Space1))
        Text(label, color = fg, fontWeight = FontWeight(InventumType.CaptionWeight), fontSize = InventumType.CaptionSize)
    }
}

enum class InventumStockState { Available, Low, Out, Reserved, Incoming, Expiring, Expired, Damaged, Blocked, Discrepancy }

/** Stock indicator using the inventory tokens. The state name is always shown as text. */
@Composable
fun StockIndicator(state: InventumStockState, label: String, modifier: Modifier = Modifier) {
    val c = LocalInventumColors.current
    val (fg, bg) = when (state) {
        InventumStockState.Available -> c.inventoryAvailableText to c.inventoryAvailableBackground
        InventumStockState.Low -> c.inventoryLowText to c.inventoryLowBackground
        InventumStockState.Out -> c.inventoryOutText to c.inventoryOutBackground
        InventumStockState.Reserved -> c.inventoryReservedText to c.inventoryReservedBackground
        InventumStockState.Incoming -> c.inventoryIncomingText to c.inventoryIncomingBackground
        InventumStockState.Expiring -> c.inventoryExpiringText to c.inventoryExpiringBackground
        InventumStockState.Expired -> c.inventoryExpiredText to c.inventoryExpiredBackground
        InventumStockState.Damaged -> c.inventoryDamagedText to c.inventoryDamagedBackground
        InventumStockState.Blocked -> c.inventoryBlockedText to c.inventoryBlockedBackground
        InventumStockState.Discrepancy -> c.inventoryDiscrepancyText to c.inventoryDiscrepancyBackground
    }
    val glyph = when (state) {
        InventumStockState.Available -> "✓"
        InventumStockState.Out, InventumStockState.Expired -> "✕"
        InventumStockState.Reserved, InventumStockState.Blocked -> "■"
        InventumStockState.Incoming -> "→"
        else -> "!"
    }
    Text(
        "$glyph $label",
        modifier.background(bg, RoundedCornerShape(InventumDimens.ComponentBadgeRadius)).padding(horizontal = InventumDimens.Space2, vertical = InventumDimens.Space1)
            .semantics { contentDescription = label },
        color = fg, fontWeight = FontWeight(InventumType.CaptionWeight), fontSize = InventumType.CaptionSize,
    )
}

@Composable
fun ProductRow(
    name: String,
    sku: String,
    quantityText: String,
    stockState: InventumStockState,
    stockLabel: String,
    modifier: Modifier = Modifier,
    onClick: (() -> Unit)? = null,
) {
    val c = LocalInventumColors.current
    val d = LocalInventumDensity.current
    Row(
        modifier.fillMaxWidth().heightIn(min = d.rowHeight)
            .background(c.surfaceDefault, RoundedCornerShape(InventumDimens.RadiusControl))
            .let { if (onClick != null) it.clickable(onClick = onClick) else it }
            .padding(horizontal = d.controlPaddingX, vertical = InventumDimens.Space2),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(InventumDimens.Space3),
    ) {
        Column(Modifier.weight(1f)) {
            Text(name, color = c.textPrimary, fontWeight = FontWeight(InventumType.BodyLargeWeight), fontSize = InventumType.BodyLargeSize)
            Text(sku, color = c.textSecondary, fontSize = InventumType.CaptionSize)
        }
        Column(horizontalAlignment = Alignment.End) {
            Text(quantityText, color = c.textPrimary, fontWeight = FontWeight(InventumType.TitleWeight), fontSize = InventumType.TitleSize)
            StockIndicator(stockState, stockLabel)
        }
    }
}

@Composable
fun InventumLoading(label: String, modifier: Modifier = Modifier) {
    val c = LocalInventumColors.current
    Row(modifier.padding(InventumDimens.Space4).semantics { contentDescription = label }, verticalAlignment = Alignment.CenterVertically) {
        CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 3.dp, color = c.actionPrimaryBackground)
        Spacer(Modifier.width(InventumDimens.Space3))
        Text(label, color = c.textSecondary, fontSize = InventumType.BodyMediumSize)
    }
}

@Composable
private fun CenteredMessage(title: String, message: String, actionLabel: String?, onAction: (() -> Unit)?, titleColor: Color, modifier: Modifier) {
    val c = LocalInventumColors.current
    Column(
        modifier.fillMaxWidth().padding(InventumDimens.Space6),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(InventumDimens.Space2),
    ) {
        Text(title, color = titleColor, fontWeight = FontWeight(InventumType.TitleWeight), fontSize = InventumType.TitleSize, textAlign = TextAlign.Center)
        Text(message, color = c.textSecondary, fontSize = InventumType.BodyMediumSize, textAlign = TextAlign.Center)
        if (actionLabel != null && onAction != null) {
            Spacer(Modifier.size(InventumDimens.Space2))
            InventumButton(actionLabel, onAction, variant = InventumButtonVariant.Secondary)
        }
    }
}

@Composable
fun InventumEmptyState(title: String, message: String, modifier: Modifier = Modifier, actionLabel: String? = null, onAction: (() -> Unit)? = null) {
    CenteredMessage(title, message, actionLabel, onAction, LocalInventumColors.current.textPrimary, modifier)
}

@Composable
fun InventumErrorState(title: String, message: String, modifier: Modifier = Modifier, retryLabel: String? = null, onRetry: (() -> Unit)? = null) {
    // Prefix keeps the error recognisable without colour.
    CenteredMessage("✕ $title", message, retryLabel, onRetry, LocalInventumColors.current.statusDangerText, modifier)
}
