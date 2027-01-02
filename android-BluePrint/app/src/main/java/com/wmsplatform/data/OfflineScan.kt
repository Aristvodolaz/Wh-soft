package com.wmsplatform.data

import com.wmsplatform.api.ScannedProduct
import com.wmsplatform.api.ScannedStockItem
import com.wmsplatform.api.ServerScanResult
import com.wmsplatform.api.WorkerTask
import com.wmsplatform.api.optionalDouble
import com.wmsplatform.api.optionalString
import com.wmsplatform.api.string
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject

/** Codes and stock of the worker's open tasks, as GET /sync/pull sends them in `taskData`. */
data class TaskData(
    val truncated: Boolean,
    val products: List<ScannedProduct>,
    val cells: List<Cell>,
    val stock: List<Stock>,
) {
    data class Cell(val id: String, val warehouseId: String, val code: String, val barcode: String?)

    data class Stock(val warehouseId: String, val item: ScannedStockItem)

    /** Same order as the server's scan: product by barcode, then by SKU, then cell by barcode or code. */
    fun find(code: String, warehouseId: String): ServerScanResult? {
        val wanted = ean(code)
        val product = products.firstOrNull { it.barcode != null && ean(it.barcode) == wanted }
            ?: products.firstOrNull { it.sku == code }
            // Old versions saved articles with spaces around them; two products under one article are no match.
            ?: products.filter { it.sku.trim() == code.trim() }.singleOrNull()
        if (product != null) {
            val items = stock.filter { it.warehouseId == warehouseId && it.item.productId == product.id }
                .map { it.item.copy(productSku = product.sku, productName = product.name) }
            return ServerScanResult("PRODUCT", product, null, null, items, offline = true)
        }
        val here = cells.filter { it.warehouseId == warehouseId }
        // A label without a barcode carries the cell code; two cells with one code are no match.
        val cell = here.firstOrNull { it.barcode == code } ?: here.filter { it.code == code }.singleOrNull() ?: return null
        val items = stock.map { it.item }.filter { it.cellId == cell.id }
        return ServerScanResult("CELL", null, cell.code, null, items, cellId = cell.id, offline = true)
    }

    /** A GTIN-14 with a leading zero is the EAN-13 printed on the box. */
    private fun ean(code: String): String =
        if (code.length == 14 && code[0] == '0' && code.all(Char::isDigit)) code.drop(1) else code
}

/** Adds the names behind the task's ids: the worker must read a cell code and an article, never an id. */
fun WorkerTask.withNames(data: TaskData?): WorkerTask {
    if (data == null) return this
    fun code(cellId: String?) = data.cells.firstOrNull { it.id == cellId }?.code
    val product = data.products.firstOrNull { it.id == productId }
    val names = listOf(
        "fromCellCode" to code(fromCellId),
        "toCellCode" to code(toCellId),
        "sku" to product?.sku,
        "productName" to product?.name,
    ).mapNotNull { (key, value) -> value?.let { key to it } }
    return if (names.isEmpty()) this else copy(metadata = metadata + names)
}

/** Null when the saved text cannot be read: then there is no offline check, as before the first pull. */
fun parseTaskData(text: String): TaskData? = runCatching {
    val root = Json.parseToJsonElement(text).jsonObject
    fun rows(key: String) = (root.getValue(key) as JsonArray).map { it as JsonObject }
    TaskData(
        truncated = root.string("truncated") == "true",
        // taskData has no unit; offline results do not show quantities with one.
        products = rows("products").map {
            ScannedProduct(it.string("id"), it.string("sku"), it.string("name"), it.optionalString("barcode"), "")
        },
        cells = rows("cells").map {
            TaskData.Cell(it.string("id"), it.string("warehouseId"), it.string("code"), it.optionalString("barcode"))
        },
        stock = rows("stock").map {
            val quantity = it.optionalDouble("quantity") ?: 0.0
            val reserved = it.optionalDouble("reservedQuantity") ?: 0.0
            TaskData.Stock(
                it.string("warehouseId"),
                ScannedStockItem(
                    id = it.string("inventoryItemId"),
                    productId = it.string("productId"),
                    productSku = null,
                    productName = null,
                    cellId = it.optionalString("cellId"),
                    cellCode = it.optionalString("cellCode"),
                    quantity = quantity,
                    reservedQuantity = reserved,
                    availableQuantity = quantity - reserved,
                    lotNumber = it.optionalString("lotNumber"),
                    serialNumber = it.optionalString("serialNumber"),
                    expiryDate = it.optionalString("expiryDate"),
                ),
            )
        },
    )
}.getOrNull()
