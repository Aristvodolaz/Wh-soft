package com.wmsplatform.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.ContextCompat
import com.google.zxing.DecodeHintType
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.wmsplatform.scanner.ScanCodeFormat
import com.wmsplatform.scanner.scanFormatFromZxing

/**
 * Returns a callback that ensures CAMERA permission and launches the ZXing 1D/QR/DataMatrix scanner.
 */
@Composable
fun rememberBarcodeAndQrScanner(
    /** Off where the screen itself sounds after the check: a beep on reading would praise a wrong code. */
    beepOnRead: Boolean = true,
    onScanned: (raw: String, format: ScanCodeFormat) -> Unit,
    onError: (String) -> Unit,
): () -> Unit {
    val context = LocalContext.current

    val scanLauncher = rememberLauncherForActivityResult(ScanContract()) { result ->
        val raw = result.contents?.trim()
        if (!raw.isNullOrEmpty()) {
            onScanned(raw, scanFormatFromZxing(result.formatName))
        }
    }

    fun launchOptions() {
        val options = ScanOptions().apply {
            setDesiredBarcodeFormats(
                listOf(
                    ScanOptions.EAN_13,
                    ScanOptions.EAN_8,
                    ScanOptions.UPC_A,
                    ScanOptions.UPC_E,
                    ScanOptions.CODE_128,
                    ScanOptions.CODE_39,
                    ScanOptions.QR_CODE,
                    ScanOptions.DATA_MATRIX,
                ),
            )
            setPrompt("Наведите камеру на код товара или ячейки")
            setBeepEnabled(beepOnRead)
            // Without this hint the reader drops the FNC1 separators of GS1-128.
            addExtra(DecodeHintType.ASSUME_GS1.name, true)
            setOrientationLocked(false)
        }
        scanLauncher.launch(options)
    }

    val permissionLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { granted ->
        if (granted) {
            launchOptions()
        } else {
            onError("Нет доступа к камере. Введите код вручную или разрешите камеру в настройках.")
        }
    }

    return {
        val hasPermission = ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.CAMERA,
        ) == PackageManager.PERMISSION_GRANTED
        if (hasPermission) {
            launchOptions()
        } else {
            permissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }
}
