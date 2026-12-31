import { AppException } from '../../../../shared/exceptions/app.exception';
import { recordInbound } from '../../../inventory/application/services/inbound-stock';
import {
  applyStockMove,
  lockMoveRows,
  Sql,
} from '../../../inventory/application/services/stock-move';
import { applyStockAdjustment } from '../../../inventory/application/services/stock-adjust';
import {
  applyPlace,
  applyReceipt,
  assertCellAccepts,
  assertSerialIsNew,
  recordReceiptRefusal,
} from '../../../inventory/application/services/receive-stock';
import {
  assertStockPermission,
  stockPermissionForMovement,
} from '../../../../shared/authz/stock-permissions';
import { applyPick, applyShip } from '../../../orders/application/services/fulfill-stock';
import {
  assertNotBeingLoaded,
  createPutAwayTask,
  createRemainderTask,
  lockItemTasks,
  syncItemTasks,
  syncOrderTasks,
} from './order-tasks';
import { continueSlotting } from '../../../optimization/application/services/slotting-chain';
import { Role } from '../../../../shared/types/role.enum';
import { TaskType } from '../../domain/entities/task.entity';
import { canPerformTask } from '../policies/task-access.policy';
import { CompletionScan, planPosting, PostingPlan } from './task-posting';

function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

/**
 * May this employee do this task: role, own warehouses and a login that is not read-only. The role is the live
 * one, and the lock keeps it until the assignment is saved. `byManager`: a manager gives work only to employees
 * attached to the warehouse; a worker who is attached to no warehouse at all may still take work themselves.
 */
export async function assertCanTakeTask(
  sql: Sql,
  input: {
    tenantId: string;
    userId: string;
    warehouseId: string;
    /** Omitted for auto-assign, which filters the types itself. */
    type?: TaskType;
    byManager: boolean;
  },
): Promise<void> {
  const [user] = list<{
    role: string;
    can_write: boolean | null;
    open: boolean;
    member: boolean;
    attached: boolean;
  }>(
    await sql.query(
      `SELECT role, can_write, (read_warehouse_ids IS NULL OR $3::uuid = ANY(read_warehouse_ids)) AS open,
              EXISTS (SELECT 1 FROM employee_warehouses w
                      WHERE w.tenant_id = u.tenant_id AND w.user_id = u.id AND w.warehouse_id = $3) AS member,
              EXISTS (SELECT 1 FROM employee_warehouses w
                      WHERE w.tenant_id = u.tenant_id AND w.user_id = u.id) AS attached
       FROM users u WHERE id = $1 AND tenant_id = $2 FOR SHARE OF u`,
      [input.userId, input.tenantId, input.warehouseId],
    ),
  );
  if (!user) throw AppException.notFound('User', input.userId);
  if (input.type && !canPerformTask(user.role, input.type)) {
    throw input.byManager
      ? AppException.unprocessable('Роль сотрудника не позволяет выполнить это задание')
      : AppException.forbidden(
          input.type === TaskType.SHIP
            ? 'Отгрузку проводит руководитель или администратор склада'
            : 'Это задание проводит руководитель или администратор склада',
        );
  }
  const outside = input.byManager
    ? !user.member
    : user.role === Role.WORKER && user.attached && !user.member;
  if (outside || !user.open) {
    throw AppException.unprocessable('Employee is not assigned to this warehouse');
  }
  if (user.can_write === false) {
    throw AppException.unprocessable(
      'У сотрудника доступ только на просмотр: задание не выполнить',
    );
  }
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
  input: {
    tenantId: string;
    warehouseId: string;
    userId: string;
    type?: string | null;
    /** Types this user may not post, so the task would be stuck on them. */
    exceptTypes?: string[];
  },
): Promise<{ id: string }> {
  const rows = list<{ id: string }>(
    await sql.query(
      `UPDATE tasks SET status = 'ASSIGNED', assigned_to = $3, assigned_at = now()
       WHERE id = (
         SELECT id FROM tasks
         WHERE tenant_id = $1 AND warehouse_id = $2 AND status = 'PENDING' AND assigned_to IS NULL
           AND ($4::varchar IS NULL OR type::text = $4)
           AND type::text <> ALL($5::text[])
         ORDER BY priority DESC, due_at NULLS LAST, created_at, id
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       RETURNING id`,
      [
        input.tenantId,
        input.warehouseId,
        input.userId,
        input.type ?? null,
        input.exceptTypes ?? [],
      ],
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
  metadata: {
    inventoryItemId?: string;
    barcode?: string;
    lotNumber?: string;
    expiryDate?: string | null;
    orderItemId?: string;
  } | null;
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
  await lockTaskParents(sql, input);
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
  const isMove = task.type === 'TRANSFER' || task.type === 'REPLENISH';
  // What this completion really did; a smaller number than planned leaves the rest as a new task.
  const done = input.scan?.quantity ?? Number(task.quantity);
  if (isMove && task.quantity && (itemId || (task.product_id && task.to_cell_id))) {
    if (done > Number(task.quantity)) {
      throw AppException.unprocessable('Перемещено больше, чем в задании');
    }
    // The terminal sends the source cell; the destination is as good a proof.
    const scannedCell = input.scan?.cellId;
    if (
      scannedCell &&
      task.from_cell_id &&
      ![task.from_cell_id, task.to_cell_id].includes(scannedCell)
    ) {
      throw AppException.unprocessable('Отсканированная ячейка не совпадает с заданием');
    }
    const sourceId = itemId ?? (await findMoveSource(sql, input, task, done));
    await applyStockMove(sql, {
      tenantId: input.tenantId,
      warehouseId: task.warehouse_id,
      inventoryItemId: sourceId,
      type: 'TRANSFER',
      quantity: done,
      fromCellId: task.from_cell_id,
      toCellId: task.to_cell_id,
      performedBy: input.performedBy,
    });
    await syncItemTasks(sql, { ...input, inventoryItemId: sourceId });
  }
  if (task.type === 'PICK' && task.order_id && itemId && task.quantity) {
    assertPickScan(task, itemId, input.scan ?? {});
    if (done > Number(task.quantity))
      throw AppException.unprocessable('Отобрано больше, чем в задании');
    // The first pick starts the picking; the web button does the same by hand.
    await sql.query(
      `UPDATE orders SET status = 'IN_PICKING' WHERE id = $1 AND tenant_id = $2 AND status = 'CONFIRMED'`,
      [task.order_id, input.tenantId],
    );
    await applyPick(sql, {
      commandId: input.commandId,
      tenantId: input.tenantId,
      orderId: task.order_id,
      barcode: task.metadata?.barcode ?? '',
      quantity: done,
      orderItemId: task.metadata?.orderItemId ?? null,
      inventoryItemId: itemId,
      cellId: task.from_cell_id,
      lotNumber: task.metadata?.lotNumber ?? null,
    });
  }
  if (task.type === 'SHIP') {
    if (!task.order_id) throw AppException.unprocessable('В задании на отгрузку не указан заказ');
    await assertNotBeingLoaded(sql, input.tenantId, task.order_id);
    // Same right as POST /orders/:id/ship: a shipment writes stock off.
    await assertStockPermission(
      sql,
      input.tenantId,
      input.performedBy,
      stockPermissionForMovement('OUTBOUND'),
    );
    await applyShip(sql, {
      commandId: input.commandId,
      tenantId: input.tenantId,
      orderId: task.order_id,
      allowPartial: false,
      performedBy: input.performedBy,
      quantity: input.scan?.quantity ?? task.quantity,
    });
  }
  const plan = planPosting(
    {
      type: task.type,
      productId: task.product_id,
      fromCellId: task.from_cell_id,
      toCellId: task.to_cell_id,
      quantity: task.quantity,
      inventoryItemId: itemId,
      orderId: task.order_id,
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
  if (task.type === 'TRANSFER') await continueSlotting(sql, input);
  const tracked =
    (task.type === 'PICK' && !!task.order_id && !!itemId) ||
    (task.type === 'PUT_AWAY' && !!itemId) ||
    // The next lot of the supply line, or a shortage the worker reports by failing the rest.
    (task.type === 'RECEIVE' && !!task.order_id);
  if (tracked && task.quantity && done < Number(task.quantity)) {
    await createRemainderTask(sql, { ...input, quantity: Number(task.quantity) - done });
  }
  if (plan.kind === 'TRANSFER')
    await syncItemTasks(sql, { ...input, inventoryItemId: plan.inventoryItemId });
  if (task.order_id)
    await syncOrderTasks(sql, { ...input, orderId: task.order_id, inventoryItemId: itemId });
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

/**
 * Order row, then the tasks of the same stock row, then this task: the web commands lock in this order too,
 * so a scan and a web command on the same goods wait for each other instead of deadlocking.
 */
async function lockTaskParents(
  sql: Sql,
  input: { tenantId: string; taskId: string },
): Promise<void> {
  const [task] = list<{ order_id: string | null; item: string | null }>(
    await sql.query(
      `SELECT order_id, metadata->>'inventoryItemId' AS item FROM tasks WHERE id = $1 AND tenant_id = $2`,
      [input.taskId, input.tenantId],
    ),
  );
  if (task?.order_id) {
    await sql.query(`SELECT id FROM orders WHERE id = $1 AND tenant_id = $2 FOR NO KEY UPDATE`, [
      task.order_id,
      input.tenantId,
    ]);
  }
  if (task?.item) await lockItemTasks(sql, input.tenantId, task.item);
}

/** A pick task names one lot in one cell. Whatever the worker did scan must be that lot. */
function assertPickScan(task: TaskRow, itemId: string, scan: CompletionScan): void {
  if (scan.productId && scan.productId !== task.product_id) {
    throw AppException.unprocessable('Отсканированный товар не совпадает с заданием');
  }
  if (scan.inventoryItemId && scan.inventoryItemId !== itemId) {
    throw AppException.unprocessable(
      'Отсканирована другая партия: возьмите товар, указанный в задании',
    );
  }
  if (scan.cellId && task.from_cell_id && scan.cellId !== task.from_cell_id) {
    throw AppException.unprocessable('Ячейка отбора не совпадает с заданием');
  }
}

/**
 * Slotting and replenishment tasks name a product and cells, not a stock row. The row is what the worker
 * scanned (item, or the cell it was taken from), else the only one that can supply the quantity.
 */
async function findMoveSource(
  sql: Sql,
  input: { tenantId: string; scan?: CompletionScan },
  task: TaskRow,
  quantity: number,
): Promise<string> {
  // All rows of the product by id, the destination included: see lockMoveRows.
  await sql.query(
    `SELECT id FROM inventory_items
     WHERE tenant_id = $1 AND warehouse_id = $2 AND product_id = $3 ORDER BY id FOR UPDATE`,
    [input.tenantId, task.warehouse_id, task.product_id],
  );
  const rows = list<{ id: string; cell_id: string; named: boolean }>(
    await sql.query(
      `SELECT id, cell_id,
              ($7::varchar IS NULL OR lot_number = $7) AND ($8::date IS NULL OR expiry_date = $8::date) AS named
       FROM inventory_items
       WHERE tenant_id = $1 AND warehouse_id = $2 AND product_id = $3
         AND cell_id IS NOT NULL AND cell_id <> $4 AND ($5::uuid IS NULL OR cell_id = $5::uuid)
         AND quantity - reserved_quantity >= $6
       ORDER BY id`,
      [
        input.tenantId,
        task.warehouse_id,
        task.product_id,
        task.to_cell_id,
        task.from_cell_id,
        quantity,
        task.metadata?.lotNumber ?? null,
        task.metadata?.expiryDate?.slice(0, 10) ?? null,
      ],
    ),
  );
  const scannedId = input.scan?.inventoryItemId;
  const scannedRow = rows.find((row) => row.id === scannedId);
  if (scannedRow) return scannedRow.id;
  // The lot the plan chose (FEFO). Another lot moves only when the worker scanned exactly that one.
  const named = rows.filter((row) => row.named);
  if (rows.length > 0 && named.length === 0 && !scannedId) {
    throw AppException.unprocessable(
      'Партии из задания нет в свободном остатке: отсканируйте товар, который перемещаете',
    );
  }
  const inScannedCell = named.filter((row) => row.cell_id === input.scan?.cellId);
  const candidates = inScannedCell.length > 0 ? inScannedCell : named;
  if (candidates.length === 1 && !scannedId) return candidates[0].id;
  if (rows.length === 0)
    throw AppException.unprocessable('Нет свободного остатка этого товара для перемещения');
  throw AppException.unprocessable(
    'Товар лежит в нескольких местах: отсканируйте товар и ячейку, откуда он взят',
  );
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
      await assertReceivingTarget(
        sql,
        input.tenantId,
        task.warehouse_id,
        plan.cellId,
        plan.productId,
      );
      if (task.order_id) {
        // Order-linked receipt: the order's own receiving path (counts against the order line, records
        // inbound_receipts), straight into the scanned cell. Never a second INBOUND for the same goods.
        await receiveAgainstOrder(sql, input, task, plan);
        return;
      }
      await assertCellAccepts(sql, {
        tenantId: input.tenantId,
        warehouseId: task.warehouse_id,
        ...plan,
      });
      await assertSerialIsNew(sql, {
        ...plan,
        tenantId: input.tenantId,
        warehouseId: task.warehouse_id,
      });
      const movementId = await recordInbound(sql, {
        tenantId: input.tenantId,
        warehouseId: task.warehouse_id,
        cellId: plan.cellId,
        productId: plan.productId,
        quantity: plan.quantity,
        performedBy: input.performedBy,
        reference,
        notes: null,
        lotNumber: plan.lotNumber,
        serialNumber: plan.serialNumber,
        expiryDate: plan.expiryDate,
      });
      const [movement] = list<{ inventory_item_id: string }>(
        await sql.query(
          `SELECT inventory_item_id FROM inventory_movements WHERE id = $1 AND tenant_id = $2`,
          [movementId, input.tenantId],
        ),
      );
      await createPutAwayTask(sql, {
        tenantId: input.tenantId,
        inventoryItemId: movement.inventory_item_id,
        quantity: plan.quantity,
      });
      return;
    case 'TRANSFER': {
      await lockMoveRows(sql, { ...input, ...plan });
      const item = await readTaskItem(
        sql,
        input.tenantId,
        plan.inventoryItemId,
        task,
        task.from_cell_id,
      );
      if (item.cell_id === plan.toCellId) {
        throw AppException.unprocessable('Товар уже лежит в этой ячейке');
      }
      if (plan.quantity === Number(item.quantity)) {
        // The whole row moves, reserved units included: their pick tasks follow it to the new cell.
        await applyPlace(sql, {
          tenantId: input.tenantId,
          warehouseId: task.warehouse_id,
          inventoryItemId: plan.inventoryItemId,
          cellId: plan.toCellId,
          performedBy: input.performedBy,
          reference,
        });
        return;
      }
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
        fromUnplaced: true,
      });
      return;
    }
    case 'COUNT': {
      // Same right as a manual adjustment: a count sets the stock, so a worker without it cannot post one.
      await assertStockPermission(sql, input.tenantId, input.performedBy, 'stock.adjust');
      const countCell = task.from_cell_id ?? task.to_cell_id;
      await readTaskItem(sql, input.tenantId, plan.inventoryItemId, task, countCell);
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
  plan: Extract<PostingPlan, { kind: 'INBOUND' }>,
): Promise<void> {
  const lines = list<{ id: string }>(
    await sql.query(
      `SELECT id FROM order_items WHERE order_id = $1 AND product_id = $2 AND tenant_id = $3
         AND ($4::uuid IS NULL OR id = $4::uuid)`,
      [task.order_id, plan.productId, input.tenantId, task.metadata?.orderItemId ?? null],
    ),
  );
  if (lines.length === 0) throw AppException.unprocessable('Товара нет в заказе этого задания');
  if (lines.length > 1)
    throw AppException.unprocessable('Товар повторяется в заказе: приёмка неоднозначна');
  const receipt = await applyReceipt(sql, {
    commandId: input.commandId,
    tenantId: input.tenantId,
    orderId: task.order_id as string,
    orderItemId: lines[0].id,
    warehouseId: task.warehouse_id,
    actualQuantity: plan.quantity,
    cellId: plan.cellId,
    lotNumber: plan.lotNumber,
    serialNumber: plan.serialNumber,
    expiryDate: plan.expiryDate,
    performedBy: input.performedBy,
  });
  await createPutAwayTask(sql, {
    tenantId: input.tenantId,
    inventoryItemId: receipt.inventoryItemId as string,
    quantity: receipt.accepted,
    orderId: task.order_id,
  });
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
  if (!cells[0])
    throw AppException.unprocessable('Ячейка приёмки не найдена на складе задания или неактивна');
  const products = list<{ id: string }>(
    await sql.query(
      `SELECT id FROM products WHERE id = $1 AND tenant_id = $2 AND is_active = true`,
      [productId, tenantId],
    ),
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
): Promise<{
  product_id: string;
  warehouse_id: string;
  cell_id: string | null;
  quantity: number;
}> {
  const rows = list<{
    product_id: string;
    warehouse_id: string;
    cell_id: string | null;
    quantity: number;
  }>(
    await sql.query(
      `SELECT product_id, warehouse_id, cell_id, quantity FROM inventory_items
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

/** The worker could not do the task. Goods of a supply that were not received go to the receipt history. */
export async function failTask(
  sql: Sql,
  input: { tenantId: string; taskId: string; performedBy: string; notes?: string | null },
): Promise<void> {
  await lockTaskParents(sql, input);
  const [task] = list<TaskRow>(
    await sql.query(
      `UPDATE tasks SET status = 'FAILED', notes = COALESCE($3, notes)
       WHERE id = $1 AND tenant_id = $2 AND status = 'IN_PROGRESS'
       RETURNING type, order_id, product_id, metadata`,
      [input.taskId, input.tenantId, input.notes ?? null],
    ),
  );
  if (!task) throw AppException.conflict('Task changed since it was read');
  if (task.type !== 'RECEIVE' || !task.order_id) return;
  await recordReceiptRefusal(sql, {
    id: input.taskId,
    tenantId: input.tenantId,
    orderId: task.order_id,
    orderItemId: task.metadata?.orderItemId,
    productId: task.product_id,
    note: input.notes,
    performedBy: input.performedBy,
  });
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
