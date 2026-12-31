package com.wmsplatform.ui.designsystem

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.tooling.preview.Preview
import androidx.compose.ui.unit.dp
import com.wmsplatform.ui.WmsTheme

// Debug-only gallery: Android Studio previews of every design-system composable in both themes.

@Composable
private fun Gallery(dark: Boolean) {
    WmsTheme(darkHighContrast = dark) {
        val c = LocalInventumColors.current
        Column(
            Modifier.fillMaxWidth().background(c.canvas).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            InventumButton("Подтвердить", {})
            InventumButton("Отмена", {}, variant = InventumButtonVariant.Secondary)
            InventumButton("Списать", {}, variant = InventumButtonVariant.Destructive)
            InventumButton("Сохранение", {}, loading = true)
            InventumButton("Недоступно", {}, enabled = false)
            InventumTextField("A-12-03", {}, label = "Ячейка")
            InventumTextField("", {}, label = "Количество", error = "Введите число")
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                StatusBadge("Готово", InventumTone.Success)
                StatusBadge("Ожидает", InventumTone.Warning)
                StatusBadge("Ошибка", InventumTone.Danger)
                StatusBadge("Инфо", InventumTone.Info)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                StockIndicator(InventumStockState.Available, "В наличии")
                StockIndicator(InventumStockState.Low, "Мало")
                StockIndicator(InventumStockState.Out, "Нет")
            }
            ProductRow("Молоко 3,2%", "SKU 4600012", "24 шт", InventumStockState.Low, "Мало", onClick = {})
            InventumLoading("Загрузка заданий")
            InventumEmptyState("Нет заданий", "Новые задания появятся здесь.", actionLabel = "Обновить", onAction = {})
            InventumErrorState("Нет связи", "Проверьте подключение к сети.", retryLabel = "Повторить", onRetry = {})
        }
    }
}

@Preview(name = "Inventum light", showBackground = true, widthDp = 360, heightDp = 1100)
@Composable
fun InventumGalleryLightPreview() = Gallery(dark = false)

@Preview(name = "Inventum dark", showBackground = true, widthDp = 360, heightDp = 1100)
@Composable
fun InventumGalleryDarkPreview() = Gallery(dark = true)
