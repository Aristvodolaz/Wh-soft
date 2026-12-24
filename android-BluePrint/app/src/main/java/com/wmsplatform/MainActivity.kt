package com.wmsplatform

import android.os.Bundle
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.wmsplatform.api.WmsClient
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.data.QuickScanOutcome
import com.wmsplatform.data.ScanController
import com.wmsplatform.data.SessionExpiredException
import com.wmsplatform.data.SessionManager
import com.wmsplatform.data.SessionStore
import com.wmsplatform.data.TaskScanOutcome
import com.wmsplatform.data.TaskScanStatus
import com.wmsplatform.data.CompletionEvidence
import com.wmsplatform.data.AuthSession
import com.wmsplatform.data.OfflineTaskController
import com.wmsplatform.data.syncNoticeText
import com.wmsplatform.offline.OfflineAccountConflict
import com.wmsplatform.offline.OfflineOwnership
import com.wmsplatform.offline.OutboxCounts
import com.wmsplatform.offline.TerminalOffline
import com.wmsplatform.offline.ownerKey
import com.wmsplatform.data.applyTaskUpdate
import com.wmsplatform.scanner.HardwareScanEvent
import com.wmsplatform.scanner.HardwareScannerBridge
import com.wmsplatform.scanner.ScanCodeFormat
import com.wmsplatform.scanner.vendorDisplayName
import com.wmsplatform.ui.LoginScreen
import com.wmsplatform.ui.QuickScanScreen
import com.wmsplatform.ui.TaskExecutionScreen
import com.wmsplatform.ui.TasksScreen
import com.wmsplatform.ui.WmsTheme
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Opens worker login (PIN or password), personal tasks, step-by-step execution and barcode/QR scanners. */
class MainActivity : ComponentActivity() {
    private val hardwareScannerBridge = HardwareScannerBridge()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val store = SessionStore(applicationContext)
        val client = WmsClient()
        val sessionManager = SessionManager(client, store)
        val offline = TerminalOffline.create(applicationContext, client, sessionManager)
        // A session restored from before account binding must claim the device data as well.
        store.loadSession()?.let { restored ->
            signInBound(store, { OfflineOwnership.claim(offline.store, ownerKey(it)) }) { restored }
        }
        val scanController = ScanController(client, sessionManager)
        setContent {
            var darkHighContrast by remember { mutableStateOf(store.isDarkHighContrast()) }
            WmsTheme(darkHighContrast = darkHighContrast) {
                Surface(modifier = Modifier.fillMaxSize()) {
                    WmsApp(
                        store = store,
                        sessionManager = sessionManager,
                        taskController = offline.tasks,
                        bindAccount = { OfflineOwnership.claim(offline.store, ownerKey(it)) },
                        scanController = scanController,
                        hardwareScanEvents = hardwareScannerBridge.events,
                        detectedVendorLabel = vendorDisplayName(hardwareScannerBridge.activeVendor),
                        darkHighContrast = darkHighContrast,
                        onToggleTheme = {
                            val next = !darkHighContrast
                            darkHighContrast = next
                            store.setDarkHighContrast(next)
                        },
                    )
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        hardwareScannerBridge.register(this)
    }

    override fun onPause() {
        hardwareScannerBridge.unregister(this)
        super.onPause()
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (hardwareScannerBridge.onHardwareKeyEvent(event)) {
            return true
        }
        return super.dispatchKeyEvent(event)
    }
}

@Composable
private fun WmsApp(
    store: SessionStore,
    sessionManager: SessionManager,
    taskController: OfflineTaskController,
    bindAccount: (AuthSession) -> Unit,
    scanController: ScanController,
    hardwareScanEvents: SharedFlow<HardwareScanEvent>,
    detectedVendorLabel: String,
    darkHighContrast: Boolean,
    onToggleTheme: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var session by remember { mutableStateOf(store.loadSession()) }
    var loading by remember { mutableStateOf(false) }
    var loadingMore by remember { mutableStateOf(false) }
    var actionLoading by remember { mutableStateOf(false) }
    var scanLoading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var outboxCounts by remember { mutableStateOf(OutboxCounts(pending = 0, rejected = 0)) }
    var completionEvidence by remember { mutableStateOf(CompletionEvidence()) }
    var taskError by remember { mutableStateOf<String?>(null) }
    var quickScanError by remember { mutableStateOf<String?>(null) }
    var tasks by remember { mutableStateOf<List<WorkerTask>>(emptyList()) }
    var nextCursor by remember { mutableStateOf<String?>(null) }
    var selectedTask by remember { mutableStateOf<WorkerTask?>(null) }
    var lastTaskScan by remember { mutableStateOf<TaskScanOutcome?>(null) }
    var showQuickScan by remember { mutableStateOf(false) }
    var quickScanOutcome by remember { mutableStateOf<QuickScanOutcome?>(null) }
    var lastWarehouseId by remember { mutableStateOf("") }
    var lastHardwareVendor by remember { mutableStateOf<String?>(null) }
    var refreshTick by remember { mutableIntStateOf(0) }

    val scannerStatusText = lastHardwareVendor?.let { "Последний скан: $it" } ?: detectedVendorLabel

    fun resetSessionOnExpiry(message: String?) {
        session = null
        selectedTask = null
        lastTaskScan = null
        showQuickScan = false
        quickScanOutcome = null
        tasks = emptyList()
        nextCursor = null
        error = message ?: "Сессия истекла или отозвана. Войдите снова"
    }

    fun submitQuickScan(warehouseId: String, rawCode: String, format: ScanCodeFormat) {
        if (scanLoading) return
        if (warehouseId.isNotBlank()) lastWarehouseId = warehouseId.trim()
        scope.launch {
            scanLoading = true
            quickScanError = null
            try {
                val result = withContext(Dispatchers.IO) {
                    scanController.quickScan(warehouseId, rawCode, format)
                }
                session = store.loadSession()
                quickScanOutcome = result
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (expired: SessionExpiredException) {
                resetSessionOnExpiry(expired.message)
            } catch (failure: Exception) {
                quickScanOutcome = null
                quickScanError = failure.message ?: "Штрихкод не найден"
            } finally {
                scanLoading = false
            }
        }
    }

    fun submitTaskScan(task: WorkerTask, rawCode: String, format: ScanCodeFormat) {
        if (scanLoading) return
        scope.launch {
            scanLoading = true
            taskError = null
            try {
                val outcome = withContext(Dispatchers.IO) {
                    scanController.scanForTask(task, rawCode, format)
                }
                session = store.loadSession()
                lastTaskScan = outcome
                // A mismatched scan proves nothing for this task, and a scan that finishes after the
                // worker moved to another task must not leak into it.
                if (outcome.status != TaskScanStatus.MISMATCH && selectedTask?.id == task.id) {
                    completionEvidence = completionEvidence.withScan(outcome.serverResult)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (expired: SessionExpiredException) {
                resetSessionOnExpiry(expired.message)
            } catch (failure: Exception) {
                taskError = failure.message ?: "Не удалось проверить штрихкод"
            } finally {
                scanLoading = false
            }
        }
    }

    val activeSession = session
    if (activeSession == null) {
        LoginScreen(
            initialBaseUrl = store.baseUrl(),
            initialTenantSlug = store.lastTenantSlug(),
            initialEmail = store.lastEmail(),
            darkHighContrast = darkHighContrast,
            loading = loading,
            error = error,
            onToggleTheme = onToggleTheme,
            onPinSubmit = { baseUrl, tenantSlug, email, pin ->
                if (loading) return@LoginScreen
                scope.launch {
                    loading = true
                    error = null
                    try {
                        val signedIn = withContext(Dispatchers.IO) {
                            signInBound(store, bindAccount) { sessionManager.loginWithPin(baseUrl, tenantSlug, email, pin) }
                        }
                        session = signedIn
                        tasks = emptyList()
                        nextCursor = null
                        selectedTask = null
                        lastTaskScan = null
                        showQuickScan = false
                        refreshTick += 1
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (failure: Exception) {
                        error = failure.message ?: "Вход по PIN не выполнен"
                    } finally {
                        loading = false
                    }
                }
            },
            onPasswordSubmit = { baseUrl, tenantSlug, email, password ->
                if (loading) return@LoginScreen
                scope.launch {
                    loading = true
                    error = null
                    try {
                        val signedIn = withContext(Dispatchers.IO) {
                            signInBound(store, bindAccount) { sessionManager.loginWithPassword(baseUrl, tenantSlug, email, password) }
                        }
                        session = signedIn
                        tasks = emptyList()
                        nextCursor = null
                        selectedTask = null
                        lastTaskScan = null
                        showQuickScan = false
                        refreshTick += 1
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (failure: Exception) {
                        error = failure.message ?: "Вход не выполнен"
                    } finally {
                        loading = false
                    }
                }
            },
        )
        return
    }

    LaunchedEffect(activeSession.accessToken, refreshTick) {
        loading = true
        error = null
        try {
            val page = withContext(Dispatchers.IO) {
                taskController.loadMyTasks()
            }
            session = store.loadSession()
            tasks = page.items
            nextCursor = page.nextCursor
            outboxCounts = taskController.counts()
            page.items.firstOrNull { it.warehouseId.isNotBlank() }?.let {
                lastWarehouseId = it.warehouseId
            }
            selectedTask?.let { current ->
                page.items.firstOrNull { it.id == current.id }?.let { selectedTask = it }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (expired: SessionExpiredException) {
            resetSessionOnExpiry(expired.message)
        } catch (failure: Exception) {
            error = failure.message ?: "Не удалось загрузить задачи"
        } finally {
            loading = false
        }
    }

    LaunchedEffect(activeSession.accessToken, selectedTask?.id, selectedTask?.status, showQuickScan) {
        hardwareScanEvents.collect { event ->
            lastHardwareVendor = vendorDisplayName(event.vendor)
            val current = selectedTask
            when {
                showQuickScan -> submitQuickScan(lastWarehouseId, event.rawValue, event.format)
                current != null && current.status == "IN_PROGRESS" ->
                    submitTaskScan(current, event.rawValue, event.format)
            }
        }
    }

    // Evidence belongs to one task: a new selection starts from nothing.
    LaunchedEffect(selectedTask?.id) {
        completionEvidence = CompletionEvidence()
    }

    fun runTaskTransition(action: suspend () -> WorkerTask) {
        if (actionLoading) return
        scope.launch {
            actionLoading = true
            taskError = null
            try {
                val updated = withContext(Dispatchers.IO) { action() }
                session = store.loadSession()
                selectedTask = updated
                tasks = applyTaskUpdate(tasks, updated)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (expired: SessionExpiredException) {
                resetSessionOnExpiry(expired.message)
            } catch (failure: Exception) {
                taskError = failure.message ?: "Операция с заданием не выполнена"
            } finally {
                actionLoading = false
                outboxCounts = taskController.counts()
            }
        }
    }

    if (showQuickScan) {
        QuickScanScreen(
            initialWarehouseId = lastWarehouseId,
            loading = scanLoading,
            scannerStatus = scannerStatusText,
            error = quickScanError,
            outcome = quickScanOutcome,
            onBack = {
                showQuickScan = false
                quickScanError = null
            },
            onScan = ::submitQuickScan,
            onOpenTask = { resolved ->
                if (resolved.warehouseId.isNotBlank()) lastWarehouseId = resolved.warehouseId
                showQuickScan = false
                selectedTask = resolved
                lastTaskScan = null
                taskError = null
            },
        )
        return
    }

    val currentTask = selectedTask
    if (currentTask != null) {
        TaskExecutionScreen(
            task = currentTask,
            actionLoading = actionLoading,
            scanLoading = scanLoading,
            scannerStatus = scannerStatusText,
            error = taskError,
            lastScanOutcome = lastTaskScan,
            onBack = {
                selectedTask = null
                lastTaskScan = null
                taskError = null
                refreshTick += 1
            },
            onRefreshTask = { runTaskTransition { taskController.refreshTask(currentTask.id) } },
            onClaim = { runTaskTransition { taskController.claimTask(currentTask.id) } },
            onStart = { runTaskTransition { taskController.startTask(currentTask.id) } },
            onScanCode = { raw, format -> submitTaskScan(currentTask, raw, format) },
            onComplete = { notes, quantity ->
                runTaskTransition {
                    taskController.completeTask(currentTask.id, notes, completionEvidence.copy(quantity = quantity))
                }
            },
            onFail = { reason -> runTaskTransition { taskController.failTask(currentTask.id, reason) } },
        )
        return
    }

    TasksScreen(
        role = activeSession.role,
        tasks = tasks,
        syncNotice = syncNoticeText(outboxCounts),
        darkHighContrast = darkHighContrast,
        loading = loading,
        loadingMore = loadingMore,
        hasMore = !nextCursor.isNullOrBlank(),
        error = error,
        onToggleTheme = onToggleTheme,
        onRefresh = { refreshTick += 1 },
        onOpenScanner = {
            quickScanError = null
            showQuickScan = true
        },
        onLoadMore = {
            val cursor = nextCursor
            if (loading || loadingMore || cursor.isNullOrBlank()) return@TasksScreen
            scope.launch {
                loadingMore = true
                error = null
                try {
                    val page = withContext(Dispatchers.IO) {
                        taskController.loadMyTasks(cursor = cursor)
                    }
                    session = store.loadSession()
                    val seenIds = tasks.map { it.id }.toSet()
                    tasks = tasks + page.items.filterNot { seenIds.contains(it.id) }
                    nextCursor = page.nextCursor
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (expired: SessionExpiredException) {
                    resetSessionOnExpiry(expired.message)
                } catch (failure: Exception) {
                    error = failure.message ?: "Не удалось загрузить следующую страницу"
                } finally {
                    loadingMore = false
                }
            }
        },
        onTaskClick = { task ->
            if (task.warehouseId.isNotBlank()) lastWarehouseId = task.warehouseId
            selectedTask = task
            lastTaskScan = null
            taskError = null
        },
        onLogout = {
            if (loading || actionLoading) return@TasksScreen
            scope.launch {
                loading = true
                val logoutResult = withContext(Dispatchers.IO) {
                    sessionManager.logout()
                }
                session = null
                selectedTask = null
                lastTaskScan = null
                showQuickScan = false
                quickScanOutcome = null
                tasks = emptyList()
                nextCursor = null
                error = logoutResult.warning
                loading = false
            }
        },
    )
}

/**
 * Signs in, then binds the device's offline data to that account. If another account still has
 * unsent work, the new session is dropped again and the reason is shown on the login screen.
 */
private fun signInBound(store: SessionStore, bindAccount: (AuthSession) -> Unit, login: () -> AuthSession): AuthSession {
    val signedIn = login()
    try {
        bindAccount(signedIn)
    } catch (conflict: OfflineAccountConflict) {
        store.clearSession()
        throw conflict
    }
    return signedIn
}
