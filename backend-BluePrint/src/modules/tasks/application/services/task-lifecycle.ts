import { AppException } from '../../../../shared/exceptions/app.exception';
import { recordInbound } from '../../../inventory/application/services/inbound-stock';
import { applyStockMove, Sql } from '../../../inventory/application/services/stock-move';
import { applyStockAdjustment } from '../../../inventory/application/services/stock-adjust';
import { applyPlace, applyReceipt } from '../../../inventory/application/services/receive-stock';
import { assertStockPermission } from '../../../../shared/authz/stock-permissions';
import { applyPick } from '../../../orders/application/services/fulfill-stock';
import { CompletionScan, planPosting, PostingPlan } from './task-posting';

function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/** One assignee wins. A second claim matches zero rows. */
export async function claimTask(
  sql: Sql,
  input: { tenantId: string; taskId: string; userId: string },
): Promise<{ id: string; assigned_to: string }> {
  const rows = list<{ id: string; assigned_to: string }>(
    await sql.query(
      `UPDATE tasks SET status = 'ASSIGNED', assigned_to = $3, assigned_at = now()
       WHERE id = $1 AND tenant_id = $2 AND status = 'PENDING' AND assigned_to IS NULL
       RETURNING id, assigned_to`,
      [input.taskId, input.tenantId, input.userId],
    ),
  );
  if (!rows[0]) throw AppException.conflict('Task was already claimed');
  return rows[0];
}

/** Take one free task. SKIP LOCKED lets the next worker take a different row. */
export async function autoAssignTask(
  sql: Sql,
  input: { tenantId: string; warehouseId: string; userId: string; type?: string | null },
): Promise<{ id: string }> {
  const rows = list<{ id: string }>(
    await sql.query(
      `UPDATE tasks SET status = 'ASSIGNED', assigned_to = $3, assigned_at = now()
       WHERE id = (
         SELECT id FROM tasks
         WHERE tenant_id = $1 AND warehouse_id = $2 AND status = 'PENDING' AND assigned_to IS NULL
           AND ($4::varchar IS NULL OR type = $4)
         ORDER BY id
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       RETURNING id`,
      [input.tenantId, input.warehouseId, input.userId, input.type ?? null],
    ),
  );
  if (!rows[0]) throw AppException.notFound('PendingTask', input.warehouseId);
  return rows[0];
}

interface TaskRow {
  id: string;
  type: string;
  status: string;
  warehouse_id: string;
  order_id: string | null;
  from_cell_id: string | null;
  to_cell_id: string | null;
  product_id: string | null;
  quantity: number | null;
  metadata: { inventoryItemId?: string; barcode?: string; lotNumber?: string } | null;
}

/** Stock effect, status, and the event row commit together. A repeat does not post again. */
export async function completeTask(
  sql: Sql,
  input: {
    commandId: string;
    tenantId: string;
    taskId: string;
    performedBy: string;
    scan?: CompletionScan;
  },
): Promise<{ repeated: boolean }> {
  const seen = list<{ id: string }>(
    await sql.query(`SELECT id FROM task_effects WHERE id = $1 AND tenant_id = $2`, [
      input.commandId,
      input.tenantId,
    ]),
  );
  if (seen[0]) return { repeated: true };
  const tasks = list<TaskRow>(
    await sql.query(
      `SELECT id, type, status, warehouse_id, order_id, from_cell_id, to_cell_id, product_id, quantity, metadata
       FROM tasks WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [input.taskId, input.tenantId],
    ),
  );
  const task = tasks[0];
  if (!task) throw AppException.notFound('Task', input.taskId);
  if (task.status !== 'IN_PROGRESS') {
    throw AppException.unprocessable(
      `Task must be IN_PROGRESS to complete (current: ${task.status})`,
    );
  }
  const itemId = task.metadata?.inventoryItemId;
  if ((task.type === 'TRANSFER' || task.type === 'REPLENISH') && itemId && task.quantity) {
    await applyStockMove(sql, {
      tenantId: input.tenantId,
      warehouseId: task.warehouse_id,
      inventoryItemId: itemId,
      type: 'TRANSFER',
      quantity: Number(task.quantity),
      fromCellId: task.from_cell_id,
      toCellId: task.to_cell_id,
      performedBy: input.performedBy,
    });
  }
  if (task.type === 'PICK' && task.order_id && itemId && task.quantity) {
    await applyPick(sql, {
      commandId: input.commandId,
      tenantId: input.tenantId,
      orderId: task.order_id,
      barcode: task.metadata?.barcode ?? '',
      quantity: Number(task.quantity),
      inventoryItemId: itemId,
      cellId: task.from_cell_id,
      lotNumber: task.metadata?.lotNumber ?? null,
    });
  }
  const plan = planPosting(
    {
      type: task.type,
      productId: task.product_id,
      fromCellId: task.from_cell_id,
      toCellId: task.to_cell_id,
      quantity: task.quantity,
    },
    input.scan ?? {},
  );
  await applyScanPlan(sql, input, task, plan);
  const updated = list<{ id: string }>(
    await sql.query(
      `UPDATE tasks SET status = 'COMPLETED', completed_at = now()
       WHERE id = $1 AND tenant_id = $2 AND status = 'IN_PROGRESS' RETURNING id`,
      [input.taskId, input.tenantId],
    ),
  );
  if (!updated[0]) throw AppException.conflict('Task changed since it was read');
  await sql.query(
    `INSERT INTO task_events (id, tenant_id, task_id, event_name) VALUES ($1,$2,$3,'task.completed')`,
    [input.commandId, input.tenantId, input.taskId],
  );
  await sql.query(`INSERT INTO task_effects (id, tenant_id, task_id) VALUES ($1,$2,$3)`, [
    input.commandId,
    input.tenantId,
    input.taskId,
  ]);
  return { repeated: false };
}

/** Applies the stock movement that the scan evidence describes. Runs inside the completion transaction. */
async function applyScanPlan(
  sql: Sql,
  input: { tenantId: string; taskId: string; commandId: string; performedBy: string },
  task: TaskRow,
  plan: PostingPlan,
): Promise<void> {
  const reference = `TASK:${input.taskId}`;
  switch (plan.kind) {
    case 'NONE':
      return;
    case 'INBOUND':
      await assertReceivingTarget(sql, input.tenantId, task.warehouse_id, plan.cellId, plan.productId);
      if (task.order_id) {
        // Order-linked receipt: the order's own receiving path (counts against the order line, records
        // inbound_receipts), then placed in the scanned cell. Never a second INBOUND for the same goods.
        await receiveAgainstOrder(sql, input, task, plan);
        return;
      }
      await recordInbound(sql, {
        tenantId: input.tenantId,
        warehouseId: task.warehouse_id,
        cellId: plan.cellId,
        productId: plan.productId,
        quantity: plan.quantity,
        performedBy: input.performedBy,
        reference,
        notes: null,
      });
      return;
    case 'TRANSFER': {
      await readTaskItem(sql, input.tenantId, plan.inventoryItemId, task, task.from_cell_id);
      await applyStockMove(sql, {
        tenantId: input.tenantId,
        warehouseId: task.warehouse_id,
        inventoryItemId: plan.inventoryItemId,
        type: 'TRANSFER',
        quantity: plan.quantity,
        fromCellId: task.from_cell_id,
        toCellId: plan.toCellId,
        performedBy: input.performedBy,
        reference,
      });
      return;
    }
    case 'COUNT': {
      // Same right as a manual adjustment: a count sets the stock, so a worker without it cannot post one.
      await assertStockPermission(sql, input.tenantId, input.performedBy, 'stock.adjust');
      const countCell = task.from_cell_id ?? task.to_cell_id;
      const item = await readTaskItem(sql, input.tenantId, plan.inventoryItemId, task, countCell);
      if (item.serial_number && plan.countedQuantity > 1) {
        // A serial item is one unit: refuse here (4xx = REJECTED), not as a DB CHECK error (RETRY forever).
        throw AppException.unprocessable('Серийный товар считается штуками: количество не больше 1');
      }
      await applyStockAdjustment(sql, {
        tenantId: input.tenantId,
        warehouseId: task.warehouse_id,
        inventoryItemId: plan.inventoryItemId,
        // What the worker saw at scan time: if stock changed since (e.g. an offline count), the count is refused.
        expectedQuantity: plan.expectedQuantity,
        actualQuantity: plan.countedQuantity,
        reason: `COUNT_TASK:${input.taskId}`,
        performedBy: input.performedBy,
      });
      return;
    }
  }
}

/** Order-linked receipt: exactly one order line must hold this product. */
async function receiveAgainstOrder(
  sql: Sql,
  input: { tenantId: string; taskId: string; commandId: string; performedBy: string },
  task: TaskRow,
  plan: { productId: string; cellId: string; quantity: number },
): Promise<void> {
  const lines = list<{ id: string }>(
    await sql.query(
      `SELECT id FROM order_items WHERE order_id = $1 AND product_id = $2 AND tenant_id = $3`,
      [task.order_id, plan.productId, input.tenantId],
    ),
  );
  if (lines.length === 0) throw AppException.unprocessable('Товара нет в заказе этого задания');
  if (lines.length > 1) throw AppException.unprocessable('Товар повторяется в заказе: приёмка неоднозначна');
  const receipt = await applyReceipt(sql, {
    commandId: input.commandId,
    tenantId: input.tenantId,
    orderId: task.order_id as string,
    orderItemId: lines[0].id,
    warehouseId: task.warehouse_id,
    actualQuantity: plan.quantity,
    performedBy: input.performedBy,
  });
  if (receipt.inventoryItemId) {
    await applyPlace(sql, {
      tenantId: input.tenantId,
      warehouseId: task.warehouse_id,
      inventoryItemId: receipt.inventoryItemId,
      cellId: plan.cellId,
    });
  }
}

/** Receiving cell must be an active cell of the task's warehouse; the product must be active. */
async function assertReceivingTarget(
  sql: Sql,
  tenantId: string,
  warehouseId: string,
  cellId: string,
  productId: string,
): Promise<void> {
  const cells = list<{ id: string }>(
    await sql.query(
      `SELECT id FROM cells WHERE id = $1 AND tenant_id = $2 AND warehouse_id = $3 AND is_active = true`,
      [cellId, tenantId, warehouseId],
    ),
  );
  if (!cells[0]) throw AppException.unprocessable('Ячейка приёмки не найдена на складе задания или неактивна');
  const products = list<{ id: string }>(
    await sql.query(`SELECT id FROM products WHERE id = $1 AND tenant_id = $2 AND is_active = true`, [
      productId,
      tenantId,
    ]),
  );
  if (!products[0]) throw AppException.unprocessable('Товар приёмки не найден или неактивен');
}

/**
 * Locks the scanned item and checks it belongs to this task's warehouse, product and, when the task
 * names one, its cell (the cell the item must be taken from or counted in).
 */
async function readTaskItem(
  sql: Sql,
  tenantId: string,
  inventoryItemId: string,
  task: TaskRow,
  expectedCellId: string | null,
): Promise<{ product_id: string; warehouse_id: string; cell_id: string; quantity: number; serial_number: string | null }> {
  const rows = list<{
    product_id: string;
    warehouse_id: string;
    cell_id: string;
    quantity: number;
    serial_number: string | null;
  }>(
    await sql.query(
      `SELECT product_id, warehouse_id, cell_id, quantity, serial_number FROM inventory_items
       WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [inventoryItemId, tenantId],
    ),
  );
  const item = rows[0];
  if (!item) throw AppException.notFound('InventoryItem', inventoryItemId);
  if (item.warehouse_id !== task.warehouse_id) {
    throw AppException.unprocessable('Товар из другого склада');
  }
  if (task.product_id && item.product_id !== task.product_id) {
    throw AppException.unprocessable('Отсканированный товар не совпадает с заданием');
  }
  if (expectedCellId && item.cell_id !== expectedCellId) {
    throw AppException.unprocessable('Товар находится не в ячейке задания');
  }
  return item;
}

/** A completed task stays completed until a compensating command. In-progress work can still be cancelled. */
export async function cancelTask(
  sql: Sql,
  input: { tenantId: string; taskId: string },
): Promise<void> {
  const tasks = list<{ status: string }>(
    await sql.query(`SELECT status FROM tasks WHERE id = $1 AND tenant_id = $2 FOR UPDATE`, [
      input.taskId,
      input.tenantId,
    ]),
  );
  const task = tasks[0];
  if (!task) throw AppException.notFound('Task', input.taskId);
  if (task.status === 'COMPLETED') {
    throw AppException.unprocessable(
      'A posted task cannot be cancelled without a compensating command',
    );
  }
  if (task.status === 'CANCELLED' || task.status === 'FAILED') {
    throw AppException.unprocessable(
      `Task is in terminal status "${task.status}" and cannot be cancelled`,
    );
  }
  const updated = list<{ id: string }>(
    await sql.query(
      `UPDATE tasks SET status = 'CANCELLED'
       WHERE id = $1 AND tenant_id = $2 AND status = $3 RETURNING id`,
      [input.taskId, input.tenantId, task.status],
    ),
  );
  if (!updated[0]) throw AppException.conflict('Task changed since it was read');
}
