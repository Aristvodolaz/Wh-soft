package com.wmsplatform.ui

import android.view.KeyEvent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.onPreviewKeyEvent
import com.wmsplatform.scanner.FastKeyRun

/**
 * A keyboard-wedge scanner types the code into the focused field as well, so a barcode would end up in the
 * quantity. The first two keys pass (they may be a person); the third fast one puts [value] back and drops the rest.
 */
@Composable
fun Modifier.ignoringScanner(value: String, restore: (String) -> Unit): Modifier {
    val run = remember { FastKeyRun() }
    var before by remember { mutableStateOf(value) }
    val current by rememberUpdatedState(value)
    val put by rememberUpdatedState(restore)
    return onPreviewKeyEvent { event ->
        val key = event.nativeKeyEvent
        if (key.action != KeyEvent.ACTION_DOWN || key.unicodeChar == 0) return@onPreviewKeyEvent false
        val position = run.next(key.eventTime)
        if (position == 1) before = current
        if (position == 3) put(before)
        position >= 3
    }
}
