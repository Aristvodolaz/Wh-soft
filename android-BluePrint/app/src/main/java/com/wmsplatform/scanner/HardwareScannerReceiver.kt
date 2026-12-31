package com.wmsplatform.scanner

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.view.KeyCharacterMap
import android.view.KeyEvent
import androidx.core.content.ContextCompat
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow

/** Adapts an Android Intent to ScanIntentExtras. */
class AndroidIntentExtras(private val intent: Intent) : ScanIntentExtras {
    override fun getString(key: String): String? = intent.getStringExtra(key)
    override fun getByteArray(key: String): ByteArray? = intent.getByteArrayExtra(key)
    override fun getInt(key: String, defaultValue: Int): Int = intent.getIntExtra(key, defaultValue)
}

/**
 * Registers BroadcastReceivers for Zebra DataWedge, Honeywell, and Urovo scan Intents
 * and captures hardware HID keyboard-wedge scanner bursts without leaking Context.
 */
class HardwareScannerBridge(
    private val dispatcher: HardwareScannerDispatcher = HardwareScannerDispatcher(),
    private val wedgeBuffer: KeyboardWedgeBuffer = KeyboardWedgeBuffer(),
    private val clockMs: () -> Long = { System.currentTimeMillis() },
) {
    private val _events = MutableSharedFlow<HardwareScanEvent>(extraBufferCapacity = 16)
    val events: SharedFlow<HardwareScanEvent> = _events.asSharedFlow()

    val activeVendor: ScannerVendor? = detectDeviceVendor(Build.MANUFACTURER, Build.MODEL)

    private var registered = false
    private var swallowUpOf = 0

    val receiver: BroadcastReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent == null) return
            // sentFromPackage exists only on API 34+; older systems yield null (unverifiable).
            val sender = if (Build.VERSION.SDK_INT >= 34) sentFromPackage else null
            if (!isTrustedScanSender(sender, context?.packageName.orEmpty())) return
            val event = dispatcher.dispatchIntent(intent.action, AndroidIntentExtras(intent))
                ?: return
            _events.tryEmit(event)
        }
    }

    fun register(context: Context) {
        if (registered) return
        val filter = IntentFilter().apply {
            dispatcher.allIntentActions().forEach { addAction(it) }
            // A DataWedge profile with "Intent category = DEFAULT" would not match a filter without it.
            addCategory(Intent.CATEGORY_DEFAULT)
        }
        ContextCompat.registerReceiver(
            context,
            receiver,
            filter,
            ContextCompat.RECEIVER_EXPORTED,
        )
        registered = true
    }

    fun unregister(context: Context) {
        if (!registered) return
        try {
            context.unregisterReceiver(receiver)
        } catch (_: IllegalArgumentException) {
            // Receiver was already unregistered by the system.
        } finally {
            registered = false
            wedgeBuffer.reset()
        }
    }

    /**
     * Captures fast bursts from external or built-in hardware HID wedge scanners.
     * Returns true when a completed scan event was emitted so UI does not treat Enter as another action.
     */
    fun onHardwareKeyEvent(event: KeyEvent): Boolean {
        if (event.action != KeyEvent.ACTION_DOWN) {
            // Swallow the release of a consumed Enter/Tab too: it would click the focused button.
            val consumed = event.keyCode == swallowUpOf
            if (consumed) swallowUpOf = 0
            return consumed
        }
        if (event.deviceId <= 0 || event.deviceId == KeyCharacterMap.VIRTUAL_KEYBOARD) return false

        val now = clockMs()
        if (event.keyCode == KeyEvent.KEYCODE_ENTER || event.keyCode == KeyEvent.KEYCODE_TAB) {
            val scanEvent = wedgeBuffer.onCommit(now) ?: return false
            swallowUpOf = event.keyCode
            val accepted = dispatcher.acceptEvent(scanEvent) ?: return true
            _events.tryEmit(accepted)
            return true
        }

        // Keyboards have no key for the GS1 separator: scanners send it as Ctrl+]. Without it a lot number
        // would swallow the fields after it.
        if (event.isCtrlPressed && event.keyCode == KeyEvent.KEYCODE_RIGHT_BRACKET) {
            wedgeBuffer.onChar(GS, now)
            return true
        }
        val unicode = event.unicodeChar
        if (unicode > 0 && !Character.isISOControl(unicode)) {
            wedgeBuffer.onChar(unicode.toChar(), now)
        }
        return false
    }
}
