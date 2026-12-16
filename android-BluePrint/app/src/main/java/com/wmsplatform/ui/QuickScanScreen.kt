package com.wmsplatform.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.data.QuickScanOutcome
import com.wmsplatform.scanner.ScanCodeFormat

/**
 * High-contrast standalone scanner screen for checking product barcodes, cell barcodes, or task QR codes.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun QuickScanScreen(
    initialWarehouseId: String,
    loading: Boolean,
    scannerStatus: String,
    error: String?,
    outcome: QuickScanOutcome?,
    onBack: () -> Unit,
    onScan: (warehouseId: String, rawCode: String, format: ScanCodeFormat) -> Unit,
    onOpenTask: (WorkerTask) -> Unit,
) {
    val palette = LocalWmsColors.current
    var warehouseId by rememberSaveable { mutableStateOf(initialWarehouseId) }
    var codeInput by rememberSaveable { mutableStateOf("") }
    var localError by rememberSaveable { mutableStateOf<String?>(null) }

    val launchCamera = rememberBarcodeAndQrScanner(
        onScanned = { raw, format ->
            codeInput = raw
            localError = null
            onScan(warehouseId, raw, format)
        },
        onError = { localError = it },
    )

    val displayedError = localError ?: error

    Scaffold(
        containerColor = palette.background,
        topBar = {
            TopAppBar(
                title = { Text("Сканер 1D / QR", fontWeight = FontWeight.Bold) },
                navigationIcon = {
                    TextButton(
                        onClick = onBack,
                        enabled = !loading,
                        colors = ButtonDefaults.textButtonColors(contentColor = palette.onTopBar),
                    ) { Text("← Назад", fontWeight = FontWeight.Bold) }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = palette.topBar,
                    titleContentColor = palette.onTopBar,
                ),
            )
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .imePadding()
                .verticalScroll(rememberScrollState())
                .padding(WmsDimens.ScreenPadding),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            OutlinedTextField(
                value = warehouseId,
                onValueChange = {
                    warehouseId = it
                    localError = null
                },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("ID склада (warehouseId)") },
                singleLine = true,
                enabled = !loading,
            )

            Surface(
                modifier = Modifier.fillMaxWidth(),
                color = palette.infoContainer,
                border = BorderStroke(WmsDimens.BorderWidth, palette.primary),
                shape = MaterialTheme.shapes.small,
            ) {
                Text(
                    text = scannerStatus,
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = palette.onInfoContainer,
                    modifier = Modifier.padding(10.dp),
                )
            }

            Button(
                onClick = {
                    localError = null
                    launchCamera()
                },
                enabled = !loading,
                colors = ButtonDefaults.buttonColors(
                    containerColor = palette.primary,
                    contentColor = palette.onPrimary,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(WmsDimens.PrimaryButtonHeight),
            ) {
                Text(
                    text = "Сканировать камерой (1D / QR)",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
            }

            OutlinedTextField(
                value = codeInput,
                onValueChange = {
                    codeInput = it
                    localError = null
                },
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Штрихкод товара, ячейки или QR-код") },
                singleLine = true,
                enabled = !loading,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(
                    onSearch = {
                        if (codeInput.isNotBlank()) {
                            onScan(warehouseId, codeInput, ScanCodeFormat.MANUAL)
                        }
                    },
                ),
            )

            OutlinedButton(
                onClick = {
                    if (codeInput.isBlank()) {
                        localError = "Введите или отсканируйте код"
                        return@OutlinedButton
                    }
                    localError = null
                    onScan(warehouseId, codeInput, ScanCodeFormat.MANUAL)
                },
                enabled = !loading,
                border = BorderStroke(WmsDimens.BorderWidth, palette.border),
                colors = ButtonDefaults.outlinedButtonColors(
                    containerColor = palette.surface,
                    contentColor = palette.onSurface,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(WmsDimens.SecondaryButtonHeight),
            ) {
                if (loading) {
                    CircularProgressIndicator(modifier = Modifier.height(22.dp), strokeWidth = 3.dp)
                } else {
                    Text("Найти по коду", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                }
            }

            if (!displayedError.isNullOrBlank()) {
                Surface(
                    modifier = Modifier.fillMaxWidth(),
                    color = palette.dangerContainer,
                    border = BorderStroke(WmsDimens.BorderWidth, palette.danger),
                    shape = MaterialTheme.shapes.medium,
                ) {
                    Text(
                        text = displayedError,
                        color = palette.onDangerContainer,
                        style = MaterialTheme.typography.bodyLarge,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(14.dp),
                    )
                }
            }

            outcome?.let { QuickScanResultCard(outcome = it, onOpenTask = onOpenTask) }
        }
    }
}

@Composable
private fun QuickScanResultCard(
    outcome: QuickScanOutcome,
    onOpenTask: (WorkerTask) -> Unit,
) {
    val palette = LocalWmsColors.current
    val task = outcome.resolvedTask
    val server = outcome.serverResult

    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = palette.surface,
        border = BorderStroke(WmsDimens.BorderWidth, palette.primary),
        shape = MaterialTheme.shapes.medium,
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "Распознанный код: ${outcome.parsedCode.lookupCode}",
                style = MaterialTheme.typography.labelLarge,
                color = palette.primary,
                fontWeight = FontWeight.Bold,
            )

            if (task != null) {
                Text(
                    text = "QR задания: ${task.title}",
                    style = MaterialTheme.typography.titleLarge,
                    color = palette.onSurface,
                )
                Text(
                    text = "${taskTypeLabel(task.type)} · ${taskStatusLabel(task.status)}",
                    color = palette.onSurfaceMuted,
                )
                Button(
                    onClick = { onOpenTask(task) },
                    colors = ButtonDefaults.buttonColors(
                        containerColor = palette.primary,
                        contentColor = palette.onPrimary,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(WmsDimens.SecondaryButtonHeight),
                ) {
                    Text("Открыть задание", fontWeight = FontWeight.Bold)
                }
            } else if (server != null) {
                when (server.matchType) {
                    "PRODUCT" -> {
                        val p = server.product
                        Text(
                            text = p?.name ?: "Товар",
                            style = MaterialTheme.typography.titleLarge,
                            color = palette.onSurface,
                        )
                        if (p != null) {
                            Text("SKU: ${p.sku} · Ед.: ${p.unit}", color = palette.onSurface)
                            p.barcode?.let { Text("Штрихкод: $it", color = palette.onSurfaceMuted) }
                        }
                    }
                    "CELL" -> {
                        Text(
                            text = "Ячейка: ${server.cellCode.orEmpty()}",
                            style = MaterialTheme.typography.titleLarge,
                            color = palette.onSurface,
                        )
                        server.zoneCode?.let { Text("Зона: $it", color = palette.onSurfaceMuted) }
                    }
                    else -> Text("Тип: ${server.matchType}", color = palette.onSurface)
                }

                val qrDetails = listOfNotNull(
                    outcome.parsedCode.lotNumber?.let { "Партия: $it" },
                    outcome.parsedCode.serialNumber?.let { "S/N: $it" },
                    outcome.parsedCode.expiryDate?.let { "Срок: $it" },
                )
                if (qrDetails.isNotEmpty()) {
                    Text(
                        text = qrDetails.joinToString(" · "),
                        style = MaterialTheme.typography.bodyLarge,
                        fontWeight = FontWeight.SemiBold,
                        color = palette.onSurface,
                    )
                }

                Text(
                    text = "Остатки (${server.inventoryItems.size}):",
                    style = MaterialTheme.typography.titleMedium,
                    color = palette.onSurface,
                )
                if (server.inventoryItems.isEmpty()) {
                    Text("Остатков не найдено", color = palette.onSurfaceMuted)
                } else {
                    server.inventoryItems.forEach { item ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            val title = listOfNotNull(
                                item.cellCode?.let { "Яч. $it" },
                                item.productSku,
                                item.lotNumber?.let { "лот $it" },
                            ).joinToString(" · ").ifBlank { item.id }
                            Text(title, color = palette.onSurface, modifier = Modifier.weight(1f))
                            Text(
                                text = "${formatQuantity(item.availableQuantity)} / ${formatQuantity(item.quantity)}",
                                color = palette.onSurface,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    }
                }
            }
        }
    }
}
