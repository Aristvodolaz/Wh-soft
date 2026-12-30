package com.wmsplatform.ui

import android.content.Context
import android.media.AudioManager
import android.media.ToneGenerator
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext

/**
 * Sound and vibration for a worker who does not look at the screen: one short signal for "accepted",
 * a long low one with three pulses for "stop". The text on the screen says the same.
 */
class ScanFeedback(context: Context) {
    // The media volume is the one a worker can always change with the side keys. Null = no audio on this device.
    private val tones = runCatching { ToneGenerator(AudioManager.STREAM_MUSIC, ToneGenerator.MAX_VOLUME) }.getOrNull()

    @Suppress("DEPRECATION") // VibratorManager exists only on API 31+, the app supports 26.
    private val vibrator = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator

    fun success() {
        tones?.startTone(ToneGenerator.TONE_PROP_BEEP, 120)
        vibrator?.vibrate(VibrationEffect.createOneShot(80, VibrationEffect.DEFAULT_AMPLITUDE))
    }

    fun error() {
        tones?.startTone(ToneGenerator.TONE_SUP_ERROR, 600)
        vibrator?.vibrate(VibrationEffect.createWaveform(longArrayOf(0, 200, 100, 200, 100, 200), -1))
    }

    fun release() {
        tones?.release()
    }
}

@Composable
fun rememberScanFeedback(): ScanFeedback {
    val context = LocalContext.current
    val feedback = remember { ScanFeedback(context) }
    DisposableEffect(feedback) { onDispose { feedback.release() } }
    return feedback
}
