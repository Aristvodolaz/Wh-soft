package com.wmsplatform.ui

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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.offline.OpStatus
import com.wmsplatform.offline.OutboxOp
import kotlinx.coroutines.launch

private enum class TaskFilter(val label: String) {
    ALL("Все"),
    IN_PROGRESS("В работе"),
    ASSIGNED("Новые"),
}

/** High-contrast personal task list with large glove-friendly controls and theme toggle. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TasksScreen(
    role: String,
    tasks: List<WorkerTask>,
    darkHighContrast: Boolean,
    loading: Boolean,
    loadingMore: Boolean,
    hasMore: Boolean,
    error: String?,
    /** Offline state for the worker: unsent or refused actions. Null when everything is sent. */
    syncNotice: String? = null,
    /** Refused actions and actions that failed to send, with the server's reason. */
    syncProblems: List<OutboxOp> = emptyList(),
    onDismissProblem: (String) -> Unit = {},
    onSendNow: () -> Unit = {},
    onToggleTheme: () -> Unit,
    onRefresh: () -> Unit,
    onOpenScanner: () -> Unit,
    onLoadMore: () -> Unit,
    onTaskClick: (WorkerTask) -> Unit,
    onLogout: () -> Unit,
    takeNextTask: TakeNextTask = rememberTakeNextTask(),
) {
    val palette = LocalWmsColors.current
    val scope = rememberCoroutineScope()
    var takingNext by remember { mutableStateOf(false) }
    var takeError by remember { mutableStateOf<String?>(null) }
    var confirmLogout by remember { mutableStateOf(false) }
    var filter by rememberSaveable { mutableStateOf(TaskFilter.ALL) }
    // Done work leaves the list. A cancelled task stays until the next refresh, so the worker learns about it.
    val openTasks = tasks.filter { it.status != "COMPLETED" && it.status != "FAILED" }
    val filteredTasks = when (filter) {
        TaskFilter.ALL -> openTasks
        TaskFilter.IN_PROGRESS -> openTasks.filter { it.status == "IN_PROGRESS" }
        TaskFilter.ASSIGNED -> openTasks.filter { it.status == "ASSIGNED" }
    }

    if (confirmLogout) {
        AlertDialog(
            onDismissRequest = { confirmLogout = false },
            containerColor = palette.surface,
            title = { Text("Выйти?") },
            text = {
                Text(
                    if (syncNotice == null) {
                        "Без связи войти снова не получится."
                    } else {
                        "На терминале остались действия, с которыми нужно разобраться. Пока это не сделано, другой " +
                            "работник здесь не войдёт. Без связи не войдёте и вы."
                    },
                    style = MaterialTheme.typography.bodyLarge,
                )
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        confirmLogout = false
                        onLogout()
                    },
                    modifier = Modifier.heightIn(min = WmsDimens.SecondaryButtonHeight),
                ) { Text("Выйти", color = palette.danger, fontWeight = FontWeight.Bold) }
            },
            dismissButton = {
                TextButton(
                    onClick = { confirmLogout = false },
                    modifier = Modifier.heightIn(min = WmsDimens.SecondaryButtonHeight),
                ) { Text("Остаться", fontWeight = FontWeight.Bold) }
            },
        )
    }

    Scaffold(
        containerColor = palette.background,
        topBar = {
            TopAppBar(
                title = { Text("Задания", fontWeight = FontWeight.Bold) },
                actions = {
                    TextButton(
                        onClick = onToggleTheme,
                        enabled = !loading,
                        modifier = Modifier.heightIn(min = WmsDimens.SecondaryButtonHeight),
                        colors = ButtonDefaults.textButtonColors(contentColor = palette.onTopBar),
                    ) { Text(if (darkHighContrast) "День" else "Ночь", fontWeight = FontWeight.Bold) }
                    TextButton(
                        onClick = {
                            takeError = null
                            onRefresh()
                        },
                        enabled = !loading,
                        modifier = Modifier.heightIn(min = WmsDimens.SecondaryButtonHeight),
                        colors = ButtonDefaults.textButtonColors(contentColor = palette.onTopBar),
                    ) { Text("Обновить", fontWeight = FontWeight.Bold) }
                    TextButton(
                        onClick = { confirmLogout = true },
                        enabled = !loading,
                        modifier = Modifier.heightIn(min = WmsDimens.SecondaryButtonHeight),
                        colors = ButtonDefaults.textButtonColors(contentColor = palette.onTopBar),
                    ) { Text("Выйти", fontWeight = FontWeight.Bold) }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = palette.topBar,
                    titleContentColor = palette.onTopBar,
                ),
            )
        },
    ) { padding ->
        when {
            loading && tasks.isEmpty() -> {
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    CircularProgressIndicator(color = palette.primary)
                }
            }
            else -> {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(padding),
                    contentPadding = PaddingValues(WmsDimens.ScreenPadding),
                    verticalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    item {
                        Button(
                            onClick = onOpenScanner,
                            enabled = !loading,
                            colors = ButtonDefaults.buttonColors(
                                containerColor = palette.primary,
                                contentColor = palette.onPrimary,
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(WmsDimens.SecondaryButtonHeight),
                        ) {
                            Text(
                                text = "Сканер штрихкода / QR",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    }

                    item {
                        OutlinedButton(
                            onClick = {
                                scope.launch {
                                    takingNext = true
                                    takeError = takeNextTask(null)
                                    takingNext = false
                                    if (takeError == null) onRefresh()
                                }
                            },
                            enabled = !loading && !takingNext,
                            border = BorderStroke(WmsDimens.BorderWidth, palette.border),
                            colors = ButtonDefaults.outlinedButtonColors(
                                containerColor = palette.surface,
                                contentColor = palette.onSurface,
                            ),
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(WmsDimens.SecondaryButtonHeight),
                        ) {
                            Text(
                                text = if (takingNext) "Ищем задание…" else "Взять следующее задание",
                                style = MaterialTheme.typography.titleMedium,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    }

                    if (role.isNotBlank()) {
                        item {
                            Text(
                                text = roleLabel(role),
                                style = MaterialTheme.typography.labelLarge,
                                color = palette.onSurfaceMuted,
                            )
                        }
                    }

                    item {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            TaskFilter.entries.forEach { entry ->
                                val selected = filter == entry
                                val count = when (entry) {
                                    TaskFilter.ALL -> openTasks.size
                                    TaskFilter.IN_PROGRESS -> openTasks.count { it.status == "IN_PROGRESS" }
                                    TaskFilter.ASSIGNED -> openTasks.count { it.status == "ASSIGNED" }
                                }
                                if (selected) {
                                    Button(
                                        onClick = { filter = entry },
                                        colors = ButtonDefaults.buttonColors(
                                            containerColor = palette.primary,
                                            contentColor = palette.onPrimary,
                                        ),
                                        modifier = Modifier
                                            .weight(1f)
                                            .height(WmsDimens.FilterButtonHeight),
                                        contentPadding = PaddingValues(horizontal = 6.dp),
                                    ) {
                                        Text("${entry.label} ($count)", maxLines = 1, fontWeight = FontWeight.Bold)
                                    }
                                } else {
                                    OutlinedButton(
                                        onClick = { filter = entry },
                                        border = BorderStroke(WmsDimens.BorderWidth, palette.border),
                                        colors = ButtonDefaults.outlinedButtonColors(
                                            containerColor = palette.surface,
                                            contentColor = palette.onSurface,
                                        ),
                                        modifier = Modifier
                                            .weight(1f)
                                            .height(WmsDimens.FilterButtonHeight),
                                        contentPadding = PaddingValues(horizontal = 6.dp),
                                    ) {
                                        Text("${entry.label} ($count)", maxLines = 1, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                            }
                        }
                    }

                    val shownError = takeError ?: error
                    if (!shownError.isNullOrBlank()) {
                        item {
                            Surface(
                                modifier = Modifier.fillMaxWidth(),
                                color = palette.dangerContainer,
                                border = BorderStroke(WmsDimens.BorderWidth, palette.danger),
                                shape = MaterialTheme.shapes.medium,
                            ) {
                                Text(
                                    text = shownError,
                                    color = palette.onDangerContainer,
                                    style = MaterialTheme.typography.bodyLarge,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.padding(14.dp),
                                )
                            }
                        }
                    }

                    if (!syncNotice.isNullOrBlank()) {
                        item {
                            Surface(
                                modifier = Modifier.fillMaxWidth(),
                                color = palette.surface,
                                border = BorderStroke(WmsDimens.BorderWidth, palette.primary),
                                shape = MaterialTheme.shapes.medium,
                            ) {
                                Text(
                                    text = syncNotice,
                                    color = palette.onSurface,
                                    style = MaterialTheme.typography.bodyLarge,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.padding(14.dp),
                                )
                            }
                        }
                    }

                    items(syncProblems, key = { it.opId }) { op ->
                        SyncProblemCard(
                            op = op,
                            taskTitle = tasks.firstOrNull { it.id == op.taskId }?.title,
                            onDismiss = { onDismissProblem(op.opId) },
                            onSendNow = onSendNow,
                        )
                    }

                    if (filteredTasks.isEmpty()) {
                        item {
                            Surface(
                                modifier = Modifier.fillMaxWidth(),
                                color = palette.surface,
                                border = BorderStroke(WmsDimens.BorderWidth, palette.border),
                                shape = MaterialTheme.shapes.medium,
                            ) {
                                Text(
                                    text = if (openTasks.isEmpty()) {
                                        "Заданий нет. Нажмите «Взять следующее задание»"
                                    } else {
                                        "В выбранном фильтре нет заданий"
                                    },
                                    style = MaterialTheme.typography.bodyLarge,
                                    color = palette.onSurface,
                                    modifier = Modifier.padding(16.dp),
                                )
                            }
                        }
                    } else {
                        items(filteredTasks, key = { it.id }) { task ->
                            TaskCard(task = task, onClick = { onTaskClick(task) })
                        }
                    }

                    if (hasMore) {
                        item {
                            OutlinedButton(
                                onClick = onLoadMore,
                                enabled = !loadingMore && !loading,
                                border = BorderStroke(WmsDimens.BorderWidth, palette.border),
                                colors = ButtonDefaults.outlinedButtonColors(
                                    containerColor = palette.surface,
                                    contentColor = palette.onSurface,
                                ),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(WmsDimens.SecondaryButtonHeight),
                            ) {
                                if (loadingMore) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.height(22.dp),
                                        strokeWidth = 3.dp,
                                    )
                                } else {
                                    Text("Загрузить ещё", fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun SyncProblemCard(
    op: OutboxOp,
    taskTitle: String?,
    onDismiss: () -> Unit,
    onSendNow: () -> Unit,
) {
    val palette = LocalWmsColors.current
    val rejected = op.status == OpStatus.REJECTED
    val action = when (op.type) {
        "TASK_START" -> "Начало"
        "TASK_COMPLETE" -> "Завершение"
        "TASK_FAIL" -> "Сообщение об ошибке"
        else -> "Действие"
    }
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = if (rejected) palette.dangerContainer else palette.warningContainer,
        border = BorderStroke(WmsDimens.BorderWidth, if (rejected) palette.danger else palette.warning),
        shape = MaterialTheme.shapes.medium,
    ) {
        val textColor = if (rejected) palette.onDangerContainer else palette.onWarningContainer
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                text = (if (rejected) "Отклонено: " else "Ожидает повтора: ") +
                    "$action, ${taskTitle ?: "задание закрыто или передано другому"}",
                style = MaterialTheme.typography.titleMedium,
                color = textColor,
                fontWeight = FontWeight.Bold,
            )
            Text(op.errorMessage.orEmpty(), style = MaterialTheme.typography.bodyMedium, color = textColor)
            if (rejected) {
                Text(
                    text = "Действие не выполнено на сервере. Откройте задание и повторите или сообщите руководителю.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = textColor,
                )
            }
            OutlinedButton(
                onClick = if (rejected) onDismiss else onSendNow,
                border = BorderStroke(WmsDimens.BorderWidth, palette.border),
                colors = ButtonDefaults.outlinedButtonColors(
                    containerColor = palette.surface,
                    contentColor = palette.onSurface,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(WmsDimens.SecondaryButtonHeight),
            ) {
                Text(if (rejected) "Прочитано, убрать" else "Отправить сейчас", fontWeight = FontWeight.Bold)
            }
        }
    }
}

@Composable
private fun TaskCard(
    task: WorkerTask,
    onClick: () -> Unit,
) {
    val palette = LocalWmsColors.current
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        colors = CardDefaults.cardColors(containerColor = palette.surface),
        border = BorderStroke(WmsDimens.BorderWidth, palette.border),
    ) {
        Column(
            modifier = Modifier.padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "${priorityLabel(task.priority)} · ${taskTypeLabel(task.type)}",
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

            val summaryParts = buildList {
                task.quantity?.let { add("Кол-во: ${formatQuantity(it)}") }
                task.metadata["zone"]?.let { add("Зона: $it") }
                task.metadata["sku"]?.let { add("Артикул: $it") }
            }
            if (summaryParts.isNotEmpty()) {
                Text(
                    text = summaryParts.joinToString(" · "),
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = FontWeight.Bold,
                    color = palette.onSurface,
                )
            }

            Button(
                onClick = onClick,
                colors = ButtonDefaults.buttonColors(
                    containerColor = palette.primary,
                    contentColor = palette.onPrimary,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .height(WmsDimens.SecondaryButtonHeight),
            ) {
                Text(
                    text = when (task.status) {
                        "IN_PROGRESS" -> "Продолжить выполнение"
                        "ASSIGNED" -> "Открыть и начать"
                        "PENDING" -> "Открыть и взять"
                        else -> "Открыть детали"
                    },
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }
}

@Composable
internal fun TaskStatusBadge(status: String) {
    val palette = LocalWmsColors.current
    val (bg, fg) = statusColors(status, palette)
    Surface(
        color = bg,
        border = BorderStroke(1.dp, fg),
        shape = MaterialTheme.shapes.small,
    ) {
        Text(
            text = taskStatusLabel(status),
            color = fg,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Bold,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
        )
    }
}

private fun roleLabel(role: String): String = when (role) {
    "WORKER" -> "Работник склада"
    "MANAGER" -> "Руководитель"
    "WAREHOUSE_ADMIN", "SUPER_ADMIN" -> "Администратор"
    "ANALYST" -> "Аналитик"
    else -> role
}

internal fun taskTypeLabel(type: String): String = when (type) {
    "SHIP" -> "Отгрузка"
    "PICK" -> "Отбор"
    "PACK" -> "Упаковка"
    "RECEIVE" -> "Приёмка"
    "PUT_AWAY" -> "Размещение"
    "TRANSFER" -> "Перемещение"
    "COUNT" -> "Инвентаризация"
    "INSPECT" -> "Проверка"
    "REPLENISH" -> "Пополнение"
    "LOAD" -> "Погрузка"
    else -> type
}

internal fun taskStatusLabel(status: String): String = when (status) {
    "PENDING" -> "Ожидает"
    "ASSIGNED" -> "Назначено"
    "IN_PROGRESS" -> "В работе"
    "COMPLETED" -> "Выполнено"
    "CANCELLED" -> "Отменено"
    "FAILED" -> "Ошибка"
    else -> status
}

internal fun priorityLabel(priority: String): String = when (priority) {
    "URGENT" -> "СРОЧНО"
    "HIGH" -> "ВЫСОКИЙ"
    "NORMAL" -> "ОБЫЧНЫЙ"
    "LOW" -> "НИЗКИЙ"
    else -> priority
}

internal fun priorityColor(priority: String, palette: WmsColorPalette): Color = when (priority) {
    "URGENT" -> palette.danger
    "HIGH" -> palette.warning
    else -> palette.onSurfaceMuted
}

internal fun statusColors(status: String, palette: WmsColorPalette): Pair<Color, Color> = when (status) {
    "IN_PROGRESS" -> palette.infoContainer to palette.onInfoContainer
    "ASSIGNED" -> palette.warningContainer to palette.onWarningContainer
    "PENDING" -> palette.surfaceVariant to palette.onSurface
    "COMPLETED" -> palette.successContainer to palette.onSuccessContainer
    "FAILED" -> palette.dangerContainer to palette.onDangerContainer
    "CANCELLED" -> palette.surfaceVariant to palette.onSurfaceMuted
    else -> palette.surfaceVariant to palette.onSurface
}

internal fun formatQuantity(value: Double): String {
    return if (value % 1.0 == 0.0) value.toInt().toString() else value.toString()
}

@Preview(showBackground = true)
@Composable
private fun TasksScreenPreview() {
    WmsTheme(darkHighContrast = true) {
        TasksScreen(
            role = "WORKER",
            tasks = listOf(
                WorkerTask("1", "Отбор SO-2847", "PICK", "IN_PROGRESS", "URGENT", "Зона A", 12.0),
                WorkerTask("2", "Приёмка PO-101", "RECEIVE", "ASSIGNED", "NORMAL", null, 40.0),
            ),
            darkHighContrast = true,
            loading = false,
            loadingMore = false,
            hasMore = false,
            error = null,
            onToggleTheme = {},
            onRefresh = {},
            onOpenScanner = {},
            onLoadMore = {},
            onTaskClick = {},
            onLogout = {},
            takeNextTask = { null },
        )
    }
}
