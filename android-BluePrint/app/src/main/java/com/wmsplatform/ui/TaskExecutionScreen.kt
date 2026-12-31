package com.wmsplatform.ui

import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Checkbox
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
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.data.TaskChecklistItem
import com.wmsplatform.data.TaskScanOutcome
import com.wmsplatform.data.TaskScanStatus
import com.wmsplatform.data.TaskWorkflowStage
import com.wmsplatform.data.buildTaskSteps
import com.wmsplatform.data.leavesRemainder
import com.wmsplatform.data.loadingPlanOf
import com.wmsplatform.data.loadingPlanProblem
import com.wmsplatform.data.failureReasonsFor
import com.wmsplatform.data.fromCellName
import com.wmsplatform.data.orderLabel
import com.wmsplatform.data.productLabel
import com.wmsplatform.data.toCellName
import com.wmsplatform.data.workflowStageOf
import com.wmsplatform.scanner.ScanCodeFormat
import kotlinx.coroutines.launch
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * High-contrast step-by-step execution screen for a single task with glove-friendly controls.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TaskExecutionScreen(
    task: WorkerTask,
    actionLoading: Boolean,
    scanLoading: Boolean,
    scannerStatus: String,
    error: String?,
    lastScanOutcome: TaskScanOutcome?,
    onBack: () -> Unit,
    onRefreshTask: () -> Unit,
    onClaim: () -> Unit,
    onStart: () -> Unit,
    onScanCode: (raw: String, format: ScanCodeFormat) -> Unit,
    /** quantity: counted value for COUNT, loaded boxes for LOAD, otherwise the planned task quantity. */
    onComplete: (notes: String?, quantity: Int?) -> Unit,
    onFail: (reason: String) -> Unit,
    takeNextTask: TakeNextTask = rememberTakeNextTask(),
) {
    val palette = LocalWmsColors.current
    val feedback = rememberScanFeedback()
    val scroll = rememberScrollState()
    val scope = rememberCoroutineScope()
    var takingNext by remember { mutableStateOf(false) }
    val stage = workflowStageOf(task.status)
    val checklist = remember(task.id, task.type, task.fromCellId, task.toCellId, task.productId, task.quantity) {
        buildTaskSteps(task)
    }

    val loadingPlan = remember(task.metadata) { loadingPlanOf(task) }
    val context = LocalContext.current
    val planProblem = remember(task.metadata) { loadingPlanProblem(task) }
    val loadingProgress = remember { LoadingProgress(context) }
    var loadedBoxes by remember(task.id) { mutableIntStateOf(loadingProgress.read(task.id)) }

    var checkedIds by rememberSaveable(task.id) { mutableStateOf(emptyList<String>()) }
    var completionNotes by rememberSaveable(task.id) { mutableStateOf("") }
    // Receipt and put-away start from the planned quantity; the worker corrects it to what was actually done.
    var quantityText by rememberSaveable(task.id) {
        mutableStateOf(if (task.type == "COUNT") "" else task.quantity?.toInt()?.toString().orEmpty())
    }
    var manualScanInput by rememberSaveable(task.id) { mutableStateOf("") }
    var showFailurePanel by rememberSaveable(task.id) { mutableStateOf(false) }
    var selectedFailureReason by rememberSaveable(task.id) { mutableStateOf(failureReasonsFor(task.type).first()) }
    var failureDetails by rememberSaveable(task.id) { mutableStateOf("") }
    var localError by rememberSaveable(task.id) { mutableStateOf<String?>(null) }

    val launchCameraScan = rememberBarcodeAndQrScanner(
        beepOnRead = false,
        onScanned = { raw, format ->
            manualScanInput = raw
            localError = null
            onScanCode(raw, format)
        },
        onError = { localError = it },
    )

    LaunchedEffect(lastScanOutcome) {
        val outcome = lastScanOutcome ?: return@LaunchedEffect
        if (outcome.status == TaskScanStatus.MATCHED) feedback.success() else feedback.error()
        if (outcome.status == TaskScanStatus.MATCHED) {
            if (outcome.matchedStepIds.isNotEmpty()) {
                checkedIds = (checkedIds + outcome.matchedStepIds).distinct()
            }
            // A serial number names one unit, and the controller sends one.
            if (task.type == "RECEIVE" && outcome.parsedCode.serialNumber != null) quantityText = "1"
            val auditNote = outcome.auditNote?.takeIf { it.isNotBlank() }
            if (auditNote != null && !completionNotes.contains(auditNote)) {
                completionNotes = if (completionNotes.isBlank()) {
                    auditNote
                } else {
                    "$completionNotes; $auditNote"
                }
            }
        }
    }

    val displayedError = localError ?: error ?: planProblem
    LaunchedEffect(displayedError) {
        if (displayedError.isNullOrBlank()) return@LaunchedEffect
        feedback.error()
        // The message is at the top; the worker may be at the bottom of the form.
        scroll.animateScrollTo(0)
    }
    LaunchedEffect(stage) {
        if (stage == TaskWorkflowStage.COMPLETED) feedback.success()
        if (stage == TaskWorkflowStage.COMPLETED || stage == TaskWorkflowStage.FAILED) {
            // The result and the next step are at the end; the new layout is measured by the second frame.
            repeat(2) { withFrameNanos {} }
            scroll.scrollTo(scroll.maxValue)
        }
    }

    val quantity = quantityText.toIntOrNull()
    val planned = task.quantity?.toInt()
    // What stays for a separate task when less than planned is done. A count has no plan to fall short of.
    val rest = if (task.type in PARTIAL_TASK_TYPES && planned != null && quantity != null) planned - quantity else 0
    // A supply may bring more than ordered: the server records the surplus of the line.
    val surplusAllowed = task.type == "RECEIVE" && task.orderId != null
    val checkedSet = checkedIds.toSet()
    val remainingSteps = if (loadingPlan != null) {
        (loadingPlan.boxes.size - loadedBoxes).coerceAtLeast(0)
    } else {
        checklist.count { !checkedSet.contains(it.id) }
    }
    val submit = {
        localError = when {
            task.type !in QUANTITY_TASK_TYPES -> null
            quantity == null -> quantityLabel(task.type) + ": укажите число"
            task.type != "COUNT" && quantity < 1 -> "Количество должно быть не меньше 1"
            task.type != "COUNT" && rest < 0 && !surplusAllowed -> "Не больше планового количества: $planned"
            else -> null
        }
        if (localError == null) {
            // For a load the server checks that every box is in.
            val done = if (loadingPlan != null) loadedBoxes else quantity.takeIf { task.type in QUANTITY_TASK_TYPES }
            onComplete(completionNotes.trim().ifBlank { null }, done)
        }
    }

    Scaffold(
        containerColor = palette.background,
        topBar = {
            TopAppBar(
                title = { Text(taskTypeLabel(task.type), fontWeight = FontWeight.Bold) },
                navigationIcon = {
                    TextButton(
                        onClick = onBack,
                        enabled = !actionLoading,
                        modifier = Modifier.heightIn(min = WmsDimens.SecondaryButtonHeight),
                        colors = ButtonDefaults.textButtonColors(contentColor = palette.onTopBar),
                    ) { Text("← Назад", fontWeight = FontWeight.Bold) }
                },
                actions = {
                    TextButton(
                        onClick = onRefreshTask,
                        enabled = !actionLoading,
                        modifier = Modifier.heightIn(min = WmsDimens.SecondaryButtonHeight),
                        colors = ButtonDefaults.textButtonColors(contentColor = palette.onTopBar),
                    ) { Text("Обновить", fontWeight = FontWeight.Bold) }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = palette.topBar,
                    titleContentColor = palette.onTopBar,
                ),
            )
        },
        // Always under the thumb: on a small terminal the form is longer than the screen.
        bottomBar = {
            if (stage == TaskWorkflowStage.IN_PROGRESS) {
                Column {
                    // The answer to a scan is seen from any place of the form. A failed check hides the previous one.
                    lastScanOutcome?.takeIf { displayedError == null }?.let { ScanAnswer(it) }
                    CompleteBar(
                        remaining = when {
                            planProblem != null -> "Схема погрузки не читается"
                            remainingSteps == 0 -> null
                            loadingPlan != null -> "Осталось загрузить мест: $remainingSteps"
                            else -> "Осталось шагов: $remainingSteps"
                        },
                        loading = actionLoading,
                        onSubmit = submit,
                    )
                }
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .imePadding()
                .verticalScroll(scroll)
                .padding(WmsDimens.ScreenPadding),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            StageStepper(stage = stage)

            TaskSummaryCard(task = task)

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

            when (stage) {
                TaskWorkflowStage.READY_TO_CLAIM -> {
                    Text(
                        text = "Шаг 1. Забронируйте задание на себя, чтобы перейти к выполнению.",
                        style = MaterialTheme.typography.bodyLarge,
                        color = palette.onSurface,
                    )
                    Button(
                        onClick = {
                            localError = null
                            onClaim()
                        },
                        enabled = !actionLoading,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = palette.primary,
                            contentColor = palette.onPrimary,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(WmsDimens.PrimaryButtonHeight),
                    ) {
                        ActionButtonContent(
                            loading = actionLoading,
                            label = "Забронировать задание",
                            spinnerColor = palette.onPrimary,
                        )
                    }
                }

                TaskWorkflowStage.READY_TO_START -> {
                    Text(
                        text = "Шаг 1. Начните выполнение задания на складе.",
                        style = MaterialTheme.typography.bodyLarge,
                        color = palette.onSurface,
                    )
                    Button(
                        onClick = {
                            localError = null
                            onStart()
                        },
                        enabled = !actionLoading,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = palette.primary,
                            contentColor = palette.onPrimary,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(WmsDimens.PrimaryButtonHeight),
                    ) {
                        ActionButtonContent(
                            loading = actionLoading,
                            label = "Начать выполнение",
                            spinnerColor = palette.onPrimary,
                        )
                    }
                }

                TaskWorkflowStage.IN_PROGRESS -> {
                    if (loadingPlan != null) {
                        LoadingGuide(
                            plan = loadingPlan,
                            loaded = loadedBoxes,
                            enabled = !actionLoading,
                            onLoadedChange = {
                                loadedBoxes = it
                                localError = if (loadingProgress.write(task.id, it)) {
                                    null
                                } else {
                                    "Место отмечено, но не сохранено: на терминале кончилась память. " +
                                        "Не закрывайте приложение и позовите руководителя"
                                }
                            },
                        )
                    } else {
                        TaskScanSection(
                            manualCode = manualScanInput,
                            scanLoading = scanLoading,
                            scannerStatus = scannerStatus,
                            disabled = actionLoading || scanLoading,
                            onCodeChange = {
                                manualScanInput = it
                                localError = null
                            },
                            onLaunchCamera = {
                                localError = null
                                launchCameraScan()
                            },
                            onSubmitCode = {
                                if (manualScanInput.isBlank()) {
                                    localError = "Введите или отсканируйте код"
                                    return@TaskScanSection
                                }
                                localError = null
                                onScanCode(manualScanInput, ScanCodeFormat.MANUAL)
                            },
                        )

                        Text(
                            text = "Шаг 2. Выполните шаги задания по порядку:",
                            style = MaterialTheme.typography.titleMedium,
                            color = palette.onSurface,
                            fontWeight = FontWeight.Bold,
                        )

                        checklist.forEachIndexed { index, step ->
                            ChecklistStepRow(
                                stepNumber = index + 1,
                                step = step,
                                checked = checkedSet.contains(step.id),
                                enabled = !actionLoading,
                                onToggle = {
                                    checkedIds = if (checkedSet.contains(step.id)) {
                                        checkedIds - step.id
                                    } else {
                                        checkedIds + step.id
                                    }
                                    localError = null
                                },
                            )
                        }
                    }

                    if (task.type in QUANTITY_TASK_TYPES) {
                        QuantityField(
                            value = quantityText,
                            label = quantityLabel(task.type),
                            enabled = !actionLoading,
                            onValueChange = {
                                quantityText = it
                                localError = null
                            },
                        )
                        if (rest < 0 && surplusAllowed) {
                            Notice("Больше планового: $quantity из $planned. Излишек ${-rest} попадёт в историю приёмки. Проверьте число.")
                        }
                        if (rest > 0) {
                            Notice(
                                if (leavesRemainder(task)) {
                                    "Меньше планового: $quantity из $planned. Остаток $rest станет отдельным заданием. " +
                                        "Его можно выполнить позже или закрыть с причиной «Недостача»."
                                } else {
                                    "Меньше планового: $quantity из $planned. Задание закроется, об остатке $rest " +
                                        "сообщите руководителю."
                                },
                            )
                        }
                    }

                    OutlinedTextField(
                        value = completionNotes,
                        onValueChange = {
                            completionNotes = it
                            localError = null
                        },
                        modifier = Modifier.fillMaxWidth().ignoringScanner(completionNotes) { completionNotes = it },
                        label = { Text("Примечание к выполнению (необязательно)") },
                        enabled = !actionLoading,
                    )

                    OutlinedButton(
                        onClick = {
                            showFailurePanel = !showFailurePanel
                            localError = null
                        },
                        enabled = !actionLoading,
                        border = BorderStroke(WmsDimens.BorderWidth, palette.danger),
                        colors = ButtonDefaults.outlinedButtonColors(
                            containerColor = palette.surface,
                            contentColor = palette.danger,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(WmsDimens.SecondaryButtonHeight),
                    ) {
                        Text(
                            text = if (showFailurePanel) "Не сообщать" else if (task.type == "RECEIVE") "Недостача или другая проблема" else "Сообщить об ошибке",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                        )
                    }

                    if (showFailurePanel) {
                        FailureReportCard(
                            reasons = failureReasonsFor(task.type),
                            selectedReason = selectedFailureReason,
                            details = failureDetails,
                            actionLoading = actionLoading,
                            onSelectReason = {
                                selectedFailureReason = it
                                localError = null
                            },
                            onDetailsChange = {
                                failureDetails = it
                                localError = null
                            },
                            onSubmitFailure = {
                                val combinedReason = if (failureDetails.isBlank()) {
                                    if (selectedFailureReason == "Другая причина") "" else selectedFailureReason
                                } else {
                                    "$selectedFailureReason: ${failureDetails.trim()}"
                                }
                                if (combinedReason.isBlank()) {
                                    localError = "Опишите причину ошибки задания"
                                    return@FailureReportCard
                                }
                                localError = null
                                onFail(combinedReason)
                            },
                        )
                    }
                }

                TaskWorkflowStage.COMPLETED,
                TaskWorkflowStage.FAILED,
                TaskWorkflowStage.CANCELLED,
                -> {
                    TerminalStageBanner(task = task, stage = stage)
                    val left = if (stage == TaskWorkflowStage.COMPLETED && leavesRemainder(task)) rest.coerceAtLeast(0) else 0
                    if (left > 0) {
                        Notice(
                            "Остаток $left вернулся в общую очередь и придёт одним из следующих заданий. " +
                                "Тогда доделайте его или закройте с причиной «Недостача».",
                        )
                    }
                    OutlinedButton(
                        onClick = {
                            scope.launch {
                                takingNext = true
                                localError = takeNextTask(task.type.takeIf { left > 0 })
                                takingNext = false
                                if (localError == null) onBack()
                            }
                        },
                        enabled = !takingNext,
                        border = BorderStroke(WmsDimens.BorderWidth, palette.border),
                        colors = ButtonDefaults.outlinedButtonColors(
                            containerColor = palette.surface,
                            contentColor = palette.onSurface,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(WmsDimens.PrimaryButtonHeight),
                    ) {
                        ActionButtonContent(
                            loading = takingNext,
                            label = if (left > 0) "Взять ещё: ${taskTypeLabel(task.type).lowercase()}" else "Взять следующее задание",
                            spinnerColor = palette.primary,
                        )
                    }
                    Button(
                        onClick = onBack,
                        colors = ButtonDefaults.buttonColors(
                            containerColor = palette.primary,
                            contentColor = palette.onPrimary,
                        ),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(WmsDimens.PrimaryButtonHeight),
                    ) {
                        Text(
                            text = "К списку заданий",
                            style = MaterialTheme.typography.titleMedium,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun ScanAnswer(outcome: TaskScanOutcome) {
    val palette = LocalWmsColors.current
    val (bg, border, textColor) = when (outcome.status) {
        TaskScanStatus.MATCHED -> Triple(palette.successContainer, palette.success, palette.onSuccessContainer)
        TaskScanStatus.MISMATCH -> Triple(palette.dangerContainer, palette.danger, palette.onDangerContainer)
        TaskScanStatus.INFO -> Triple(palette.surface, palette.border, palette.onSurface)
    }
    Surface(
        modifier = Modifier.fillMaxWidth().semantics { liveRegion = LiveRegionMode.Assertive },
        color = bg,
        border = BorderStroke(WmsDimens.BorderWidth, border),
    ) {
        Column(modifier = Modifier.padding(horizontal = WmsDimens.ScreenPadding, vertical = 8.dp)) {
            Text(outcome.headline, color = textColor, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            Text(outcome.details, color = textColor, style = MaterialTheme.typography.bodyMedium)
        }
    }
}

@Composable
private fun CompleteBar(remaining: String?, loading: Boolean, onSubmit: () -> Unit) {
    val palette = LocalWmsColors.current
    Surface(color = palette.surface, border = BorderStroke(1.dp, palette.border)) {
        Button(
            onClick = onSubmit,
            enabled = !loading && remaining == null,
            colors = ButtonDefaults.buttonColors(
                containerColor = palette.success,
                contentColor = palette.onSuccess,
                // The default grey is unreadable in sunlight, and this text says what is still to do.
                disabledContainerColor = palette.warningContainer,
                disabledContentColor = palette.onWarningContainer,
            ),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = WmsDimens.ScreenPadding, vertical = 8.dp)
                .height(WmsDimens.PrimaryButtonHeight),
        ) {
            ActionButtonContent(
                loading = loading,
                label = remaining ?: "Завершить задание",
                spinnerColor = palette.onWarningContainer,
            )
        }
    }
}

/** Two big keys around the number: one unit less or more without the on-screen keyboard. */
@Composable
private fun QuantityField(value: String, label: String, enabled: Boolean, onValueChange: (String) -> Unit) {
    val palette = LocalWmsColors.current
    val number = value.toIntOrNull()

    @Composable
    fun StepButton(sign: String, name: String, next: Int, active: Boolean) = OutlinedButton(
        onClick = { onValueChange(next.toString()) },
        enabled = enabled && active,
        border = BorderStroke(WmsDimens.BorderWidth, palette.border),
        colors = ButtonDefaults.outlinedButtonColors(containerColor = palette.surface, contentColor = palette.onSurface),
        modifier = Modifier.size(WmsDimens.PrimaryButtonHeight).semantics { contentDescription = name },
        contentPadding = PaddingValues(0.dp),
    ) { Text(sign, style = MaterialTheme.typography.headlineLarge) }

    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        StepButton("−", "Меньше на один", (number ?: 0) - 1, active = (number ?: 0) > 0)
        OutlinedTextField(
            value = value,
            onValueChange = { onValueChange(it.filter(Char::isDigit).take(MAX_QUANTITY_DIGITS)) },
            modifier = Modifier.weight(1f).ignoringScanner(value, onValueChange),
            label = { Text(label) },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            enabled = enabled,
        )
        StepButton("+", "Больше на один", (number ?: 0) + 1, active = true)
    }
}

private const val MAX_QUANTITY_DIGITS = 7

@Composable
private fun Notice(text: String) {
    val palette = LocalWmsColors.current
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = palette.warningContainer,
        border = BorderStroke(WmsDimens.BorderWidth, palette.warning),
        shape = MaterialTheme.shapes.small,
    ) {
        Text(
            text = text,
            style = MaterialTheme.typography.bodyLarge,
            color = palette.onWarningContainer,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(12.dp),
        )
    }
}

@Composable
private fun StageStepper(stage: TaskWorkflowStage) {
    val activeStep = when (stage) {
        TaskWorkflowStage.READY_TO_CLAIM, TaskWorkflowStage.READY_TO_START -> 1
        TaskWorkflowStage.IN_PROGRESS -> 2
        TaskWorkflowStage.COMPLETED, TaskWorkflowStage.FAILED, TaskWorkflowStage.CANCELLED -> 3
    }
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        StepChip("1. Старт", active = activeStep == 1, completed = activeStep > 1, modifier = Modifier.weight(1f))
        StepChip("2. Работа", active = activeStep == 2, completed = activeStep > 2, modifier = Modifier.weight(1f))
        StepChip("3. Итог", active = activeStep == 3, completed = false, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun StepChip(
    label: String,
    active: Boolean,
    completed: Boolean,
    modifier: Modifier = Modifier,
) {
    val palette = LocalWmsColors.current
    val (bg, fg) = when {
        active -> palette.primary to palette.onPrimary
        completed -> palette.successContainer to palette.onSuccessContainer
        else -> palette.surfaceVariant to palette.onSurfaceMuted
    }
    Surface(
        modifier = modifier,
        color = bg,
        border = BorderStroke(1.dp, if (active) palette.primary else palette.border),
        shape = MaterialTheme.shapes.small,
    ) {
        Text(
            text = label,
            color = fg,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 10.dp),
        )
    }
}

@Composable
private fun TaskSummaryCard(task: WorkerTask) {
    val palette = LocalWmsColors.current
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = palette.surface,
        border = BorderStroke(WmsDimens.BorderWidth, palette.border),
        shape = MaterialTheme.shapes.medium,
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = priorityLabel(task.priority),
                    style = MaterialTheme.typography.labelLarge,
                    color = priorityColor(task.priority, palette),
                    fontWeight = FontWeight.Bold,
                )
                TaskStatusBadge(status = task.status)
            }
            Text(
                text = task.title.ifBlank { "Задание" },
                style = MaterialTheme.typography.titleLarge,
                color = palette.onSurface,
            )
            task.description?.takeIf { it.isNotBlank() }?.let {
                Text(it, style = MaterialTheme.typography.bodyLarge, color = palette.onSurfaceMuted)
            }
            task.quantity?.let { DetailRow("Количество", formatQuantity(it)) }
            fromCellName(task)?.let { DetailRow("Из ячейки", it) }
            toCellName(task)?.let { DetailRow("В ячейку", it) }
            productLabel(task)?.let { DetailRow("Товар", it) }
            orderLabel(task)?.let { DetailRow("Заказ", it) }
            task.dueAt?.let { DetailRow("Срок", momentText(it)) }
            SHOWN_METADATA.forEach { (key, label) -> task.metadata[key]?.let { DetailRow(label, it.substringBefore('T')) } }
            task.notes?.takeIf { it.isNotBlank() }?.let { DetailRow("Примечание", it) }
        }
    }
}

@Composable
private fun DetailRow(label: String, value: String) {
    val palette = LocalWmsColors.current
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = "$label:",
            style = MaterialTheme.typography.bodyMedium,
            color = palette.onSurfaceMuted,
        )
        Text(
            text = value,
            modifier = Modifier.weight(1f).padding(start = 12.dp),
            textAlign = TextAlign.End,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Bold,
            color = palette.onSurface,
        )
    }
}

@Composable
private fun ChecklistStepRow(
    stepNumber: Int,
    step: TaskChecklistItem,
    checked: Boolean,
    enabled: Boolean,
    onToggle: () -> Unit,
) {
    val palette = LocalWmsColors.current
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(enabled = enabled, onClick = onToggle),
        color = if (checked) palette.successContainer else palette.surface,
        border = BorderStroke(
            width = WmsDimens.BorderWidth,
            color = if (checked) palette.success else palette.border,
        ),
        shape = MaterialTheme.shapes.medium,
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Checkbox(
                checked = checked,
                onCheckedChange = if (enabled) { _ -> onToggle() } else null,
            )
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "$stepNumber. ${step.title}",
                    style = MaterialTheme.typography.bodyLarge,
                    color = if (checked) palette.onSuccessContainer else palette.onSurface,
                    fontWeight = FontWeight.Bold,
                )
                step.detail?.takeIf { it.isNotBlank() }?.let {
                    Text(
                        text = it,
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (checked) palette.onSuccessContainer else palette.onSurfaceMuted,
                    )
                }
            }
        }
    }
}

@Composable
private fun FailureReportCard(
    reasons: List<String>,
    selectedReason: String,
    details: String,
    actionLoading: Boolean,
    onSelectReason: (String) -> Unit,
    onDetailsChange: (String) -> Unit,
    onSubmitFailure: () -> Unit,
) {
    val palette = LocalWmsColors.current
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = palette.warningContainer,
        border = BorderStroke(WmsDimens.BorderWidth, palette.warning),
        shape = MaterialTheme.shapes.medium,
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Text(
                text = "Причина невозможности выполнения:",
                style = MaterialTheme.typography.titleMedium,
                color = palette.onWarningContainer,
                fontWeight = FontWeight.Bold,
            )
            reasons.forEach { reason ->
                val selected = reason == selectedReason
                OutlinedButton(
                    onClick = { onSelectReason(reason) },
                    enabled = !actionLoading,
                    border = BorderStroke(
                        width = WmsDimens.BorderWidth,
                        color = if (selected) palette.danger else palette.border,
                    ),
                    colors = ButtonDefaults.outlinedButtonColors(
                        containerColor = if (selected) palette.dangerContainer else palette.surface,
                        contentColor = if (selected) palette.onDangerContainer else palette.onSurface,
                    ),
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(WmsDimens.FilterButtonHeight),
                ) {
                    Text(reason, fontWeight = if (selected) FontWeight.Bold else FontWeight.SemiBold)
                }
            }

            OutlinedTextField(
                value = details,
                onValueChange = onDetailsChange,
                modifier = Modifier.fillMaxWidth().ignoringScanner(details, onDetailsChange),
                label = { Text("Комментарий для руководителя") },
                enabled = !actionLoading,
            )

            Button(
                onClick = onSubmitFailure,
                enabled = !actionLoading,
                colors = ButtonDefaults.buttonColors(
                    containerColor = palette.danger,
                    contentColor = palette.onDanger,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(WmsDimens.PrimaryButtonHeight),
            ) {
                ActionButtonContent(
                    loading = actionLoading,
                    label = "Закрыть с этой причиной",
                    spinnerColor = palette.onDanger,
                )
            }
        }
    }
}

@Composable
private fun TerminalStageBanner(task: WorkerTask, stage: TaskWorkflowStage) {
    val palette = LocalWmsColors.current
    val (bg, border, textColor, title) = when (stage) {
        TaskWorkflowStage.COMPLETED -> Quadruple(
            palette.successContainer,
            palette.success,
            palette.onSuccessContainer,
            "Готово. Если связи нет, отправим сами, когда она появится",
        )
        TaskWorkflowStage.FAILED -> Quadruple(
            palette.dangerContainer,
            palette.danger,
            palette.onDangerContainer,
            "Задание закрыто с причиной",
        )
        else -> Quadruple(
            palette.surfaceVariant,
            palette.border,
            palette.onSurface,
            "Задание закрыто (${taskStatusLabel(task.status)})",
        )
    }

    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = bg,
        border = BorderStroke(WmsDimens.BorderWidth, border),
        shape = MaterialTheme.shapes.medium,
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(title, style = MaterialTheme.typography.titleMedium, color = textColor, fontWeight = FontWeight.Bold)
            task.completedAt?.let { Text("Завершено: ${momentText(it)}", color = textColor, style = MaterialTheme.typography.bodyMedium) }
        }
    }
}

private data class Quadruple<A, B, C, D>(val first: A, val second: B, val third: C, val fourth: D)

@Composable
private fun TaskScanSection(
    manualCode: String,
    scanLoading: Boolean,
    scannerStatus: String,
    disabled: Boolean,
    onCodeChange: (String) -> Unit,
    onLaunchCamera: () -> Unit,
    onSubmitCode: () -> Unit,
) {
    val palette = LocalWmsColors.current
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = palette.infoContainer,
        border = BorderStroke(WmsDimens.BorderWidth, palette.primary),
        shape = MaterialTheme.shapes.medium,
    ) {
        Column(
            modifier = Modifier.padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = "Отсканируйте товар или ячейку",
                style = MaterialTheme.typography.titleMedium,
                color = palette.onInfoContainer,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = scannerStatus,
                style = MaterialTheme.typography.bodySmall,
                color = palette.onInfoContainer,
                fontWeight = FontWeight.SemiBold,
            )
            Button(
                onClick = onLaunchCamera,
                enabled = !disabled,
                colors = ButtonDefaults.buttonColors(
                    containerColor = palette.primary,
                    contentColor = palette.onPrimary,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(WmsDimens.PrimaryButtonHeight),
            ) {
                ActionButtonContent(
                    loading = scanLoading,
                    label = "Сканировать камерой",
                    spinnerColor = palette.onPrimary,
                )
            }
            OutlinedTextField(
                value = manualCode,
                onValueChange = onCodeChange,
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Код вручную") },
                singleLine = true,
                enabled = !disabled,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { onSubmitCode() }),
            )
            OutlinedButton(
                onClick = onSubmitCode,
                enabled = !disabled,
                border = BorderStroke(WmsDimens.BorderWidth, palette.border),
                colors = ButtonDefaults.outlinedButtonColors(
                    containerColor = palette.surface,
                    contentColor = palette.onSurface,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(WmsDimens.SecondaryButtonHeight),
            ) {
                Text("Проверить код", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
            }
        }
    }
}

@Composable
private fun ActionButtonContent(loading: Boolean, label: String, spinnerColor: Color) {
    if (loading) {
        CircularProgressIndicator(
            modifier = Modifier.height(24.dp),
            color = spinnerColor,
            strokeWidth = 3.dp,
        )
    } else {
        Text(
            text = label,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
        )
    }
}

@Preview(showBackground = true)
@Composable
private fun TaskExecutionScreenDarkPreview() {
    WmsTheme(darkHighContrast = true) {
        TaskExecutionScreen(
            task = WorkerTask(
                id = "t-1",
                title = "Отбор SO-2847",
                type = "PICK",
                status = "IN_PROGRESS",
                priority = "URGENT",
                description = "Собрать 5 шт из ячейки A-01-01",
                quantity = 5.0,
                warehouseId = "wh-1",
                fromCellId = "A-01-01",
                productId = "SKU-001",
            ),
            actionLoading = false,
            scanLoading = false,
            scannerStatus = "Zebra DataWedge",
            error = null,
            lastScanOutcome = null,
            onBack = {},
            onRefreshTask = {},
            onClaim = {},
            onStart = {},
            onScanCode = { _, _ -> },
            onComplete = { _, _ -> },
            onFail = {},
            takeNextTask = { null },
        )
    }
}

/** The task's extra data a worker can use. The rest is service data: ids, sources, the loading scheme. */
private val SHOWN_METADATA = listOf(
    "barcode" to "Штрихкод",
    "lotNumber" to "Партия",
    "serialNumber" to "Серийный номер",
    "expiryDate" to "Годен до",
    "zone" to "Зона",
)

/** Server time as the worker's clock shows it. */
private fun momentText(iso: String): String = runCatching {
    Instant.parse(iso).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("dd.MM.yyyy HH:mm"))
}.getOrDefault(iso)

/** The server turns the undone part of these into a new free task. */
private val PARTIAL_TASK_TYPES = setOf("RECEIVE", "PUT_AWAY", "PICK")

private val QUANTITY_TASK_TYPES = PARTIAL_TASK_TYPES + "COUNT"

private fun quantityLabel(type: String): String = when (type) {
    "RECEIVE" -> "Принято, шт."
    "PUT_AWAY" -> "Размещено, шт."
    "PICK" -> "Отобрано, шт."
    else -> "Пересчитано, шт."
}
