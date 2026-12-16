package com.wmsplatform.api

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Test

class ApiContractTest {
    private val json = Json { ignoreUnknownKeys = true }

    @Test
    fun loginRequestBodyMatchesAuthContract() {
        val raw = loginRequestJson(" Worker@Example.com ", "Secret1", " Acme ")
        val body = json.parseToJsonElement(raw).jsonObject

        assertEquals(setOf("email", "password", "tenantSlug"), body.keys)
        assertEquals("worker@example.com", body.getValue("email").jsonPrimitive.content)
        assertEquals("Secret1", body.getValue("password").jsonPrimitive.content)
        assertEquals("Acme", body.getValue("tenantSlug").jsonPrimitive.content)
    }

    @Test
    fun pinLoginRequestBodyMatchesMobilePinContract() {
        val raw = pinLoginRequestJson(" Stepan.Worker@Blueprint.COM ", " 123456 ", " blueprint-log ")
        val body = json.parseToJsonElement(raw).jsonObject

        assertEquals(setOf("email", "pin", "tenantSlug"), body.keys)
        assertEquals("stepan.worker@blueprint.com", body.getValue("email").jsonPrimitive.content)
        assertEquals("123456", body.getValue("pin").jsonPrimitive.content)
        assertEquals("blueprint-log", body.getValue("tenantSlug").jsonPrimitive.content)
    }

    @Test
    fun pinValidationRejectsInvalidPinsAndEmptyFields() {
        assertNull(validatePin("1234"))
        assertNull(validatePin("12345678"))
        assertNotNull(validatePin(""))
        assertNotNull(validatePin("123"))
        assertNotNull(validatePin("123456789"))
        assertNotNull(validatePin("12a4"))

        assertThrows(ApiException::class.java) {
            pinLoginRequestJson("worker@acme.com", "123", "acme")
        }
        assertThrows(ApiException::class.java) {
            pinLoginRequestJson("worker@acme.com", "123456789", "acme")
        }
        assertThrows(ApiException::class.java) {
            pinLoginRequestJson("worker@acme.com", "12ab", "acme")
        }
        assertThrows(ApiException::class.java) {
            pinLoginRequestJson("invalid-email", "1234", "acme")
        }
        assertThrows(ApiException::class.java) {
            pinLoginRequestJson("worker@acme.com", "1234", "  ")
        }
    }

    @Test
    fun taskListMappingReadsWrappedMyTasksPage() {
        val raw = """
            {
              "success": true,
              "data": {
                "items": [
                  {
                    "id": "11111111-1111-1111-1111-111111111111",
                    "tenantId": "tenant",
                    "warehouseId": "warehouse",
                    "orderId": null,
                    "type": "PICK",
                    "status": "ASSIGNED",
                    "priority": "URGENT",
                    "title": "Сборка SO-2847",
                    "description": "Зона A",
                    "quantity": 15,
                    "metadata": { "zone": "A" },
                    "createdAt": "2026-12-07T08:00:00.000Z"
                  },
                  {
                    "id": "22222222-2222-2222-2222-222222222222",
                    "type": "RECEIVE",
                    "status": "PENDING",
                    "priority": "NORMAL",
                    "title": "Приёмка PO-0091",
                    "description": null,
                    "quantity": null
                  }
                ],
                "nextCursor": "cursor-2"
              },
              "timestamp": "2026-12-07T08:00:00.000Z"
            }
        """.trimIndent()

        val page = mapTaskPage(raw)

        assertEquals("cursor-2", page.nextCursor)
        assertEquals(2, page.items.size)
        val first = page.items[0]
        assertEquals("11111111-1111-1111-1111-111111111111", first.id)
        assertEquals("Сборка SO-2847", first.title)
        assertEquals("PICK", first.type)
        assertEquals("ASSIGNED", first.status)
        assertEquals("URGENT", first.priority)
        assertEquals("Зона A", first.description)
        assertEquals(15.0, first.quantity!!, 0.0)
        val second = page.items[1]
        assertEquals("RECEIVE", second.type)
        assertNull(second.description)
        assertNull(second.quantity)

        val empty = mapTaskPage("""{"success":true,"data":{"items":[],"nextCursor":null}}""")
        assertEquals(emptyList<WorkerTask>(), empty.items)
        assertNull(empty.nextCursor)
    }

    @Test
    fun mapTaskReadsAllServerFieldsAndMetadata() {
        val raw = """
            {
              "success": true,
              "data": {
                "id": "task-1",
                "warehouseId": "wh-1",
                "orderId": "ord-1",
                "type": "TRANSFER",
                "status": "IN_PROGRESS",
                "priority": "HIGH",
                "title": "Перемещение в A-02",
                "description": "Паллета 4",
                "fromCellId": "cell-from",
                "toCellId": "cell-to",
                "productId": "prod-1",
                "quantity": 12,
                "dueAt": "2026-12-14T15:00:00.000Z",
                "startedAt": "2026-12-14T12:00:00.000Z",
                "completedAt": null,
                "notes": "Проверить пломбу",
                "metadata": {
                  "zone": "A",
                  "sku": "SKU-001",
                  "nested": { "ignored": true }
                }
              }
            }
        """.trimIndent()

        val task = mapTask(raw)

        assertEquals("task-1", task.id)
        assertEquals("wh-1", task.warehouseId)
        assertEquals("ord-1", task.orderId)
        assertEquals("TRANSFER", task.type)
        assertEquals("IN_PROGRESS", task.status)
        assertEquals("HIGH", task.priority)
        assertEquals("cell-from", task.fromCellId)
        assertEquals("cell-to", task.toCellId)
        assertEquals("prod-1", task.productId)
        assertEquals(12.0, task.quantity!!, 0.0)
        assertEquals("Проверить пломбу", task.notes)
        assertEquals(mapOf("zone" to "A", "sku" to "SKU-001"), task.metadata)
    }

    @Test
    fun completeAndFailRequestJsonMatchCompleteTaskDto() {
        assertEquals("{}", completeTaskRequestJson(null))
        assertEquals("{}", completeTaskRequestJson("   "))

        val completePayload = json.parseToJsonElement(completeTaskRequestJson("  Готово  ")).jsonObject
        assertEquals(setOf("notes"), completePayload.keys)
        assertEquals("Готово", completePayload.getValue("notes").jsonPrimitive.content)

        val failPayload = json.parseToJsonElement(failTaskRequestJson("  Недостача количества  ")).jsonObject
        assertEquals(setOf("notes"), failPayload.keys)
        assertEquals("Недостача количества", failPayload.getValue("notes").jsonPrimitive.content)

        assertThrows(ApiException::class.java) {
            failTaskRequestJson("   ")
        }
    }

    @Test
    fun myTasksUrlBuildsEncodedQueryParameters() {
        assertEquals("http://10.0.2.2:3030/api/v1/tasks/my", myTasksUrl("http://10.0.2.2:3030/api/v1/"))
        assertEquals(
            "http://10.0.2.2:3030/api/v1/tasks/my?cursor=c%2B1&limit=25&search=SO+2847",
            myTasksUrl("http://10.0.2.2:3030/api/v1", cursor = "c+1", limit = 25, search = "SO 2847"),
        )
    }

    @Test
    fun scanInventoryUrlEncodesBarcodeAndWarehouseId() {
        assertEquals(
            "http://10.0.2.2:3030/api/v1/inventory/scan?barcode=5901234123457&warehouseId=wh-1",
            scanInventoryUrl("http://10.0.2.2:3030/api/v1/", " 5901234123457 ", " wh-1 "),
        )
        assertThrows(ApiException::class.java) {
            scanInventoryUrl("http://10.0.2.2:3030/api/v1", "  ", "wh-1")
        }
        assertThrows(ApiException::class.java) {
            scanInventoryUrl("http://10.0.2.2:3030/api/v1", "123", "")
        }
    }

    @Test
    fun mapScanResultReadsProductAndCellPayloads() {
        val productBody = """
            {
              "success": true,
              "data": {
                "matchType": "PRODUCT",
                "product": {
                  "id": "prod-1",
                  "sku": "SKU-001",
                  "name": "Кабель USB-C",
                  "barcode": "5901234123457",
                  "unit": "PIECE"
                },
                "inventoryItems": [
                  {
                    "id": "inv-1",
                    "productId": "prod-1",
                    "cellId": "cell-1",
                    "cell": { "id": "cell-1", "code": "A-01-01" },
                    "quantity": 25,
                    "reservedQuantity": 5,
                    "availableQuantity": 20,
                    "lotNumber": "LOT-1",
                    "serialNumber": null,
                    "expiryDate": null
                  }
                ]
              }
            }
        """.trimIndent()

        val productScan = mapScanResult(productBody)
        assertEquals("PRODUCT", productScan.matchType)
        assertEquals("SKU-001", productScan.product?.sku)
        assertEquals("A-01-01", productScan.inventoryItems.first().cellCode)
        assertEquals(20.0, productScan.inventoryItems.first().availableQuantity, 0.0)

        val cellBody = """
            {
              "success": true,
              "data": {
                "matchType": "CELL",
                "cellCode": "B-02-03",
                "zoneCode": "GS-01",
                "inventoryItems": []
              }
            }
        """.trimIndent()

        val cellScan = mapScanResult(cellBody)
        assertEquals("CELL", cellScan.matchType)
        assertEquals("B-02-03", cellScan.cellCode)
        assertEquals("GS-01", cellScan.zoneCode)
    }
}
