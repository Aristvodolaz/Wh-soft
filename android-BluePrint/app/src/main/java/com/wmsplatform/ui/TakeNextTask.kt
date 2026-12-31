package com.wmsplatform.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import com.wmsplatform.offline.TerminalOffline
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Takes the next free task, optionally of one type. Returns the reason when nothing was taken. */
typealias TakeNextTask = suspend (type: String?) -> String?

@Composable
fun rememberTakeNextTask(): TakeNextTask {
    val context = LocalContext.current
    return remember(context) {
        { type ->
            withContext(Dispatchers.IO) {
                try {
                    TerminalOffline.get(context).tasks.takeNextTask(type)
                    null
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (failure: Exception) {
                    failure.message ?: "Не удалось взять задание"
                }
            }
        }
    }
}
