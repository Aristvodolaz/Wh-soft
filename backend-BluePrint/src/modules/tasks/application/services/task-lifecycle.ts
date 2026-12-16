import { AppException } from '../../../../shared/exceptions/app.exception';
import { applyStockMove, Sql } from '../../../inventory/application/services/stock-move';
import { applyPick } from '../../../orders/application/services/fulfill-stock';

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
  input: { commandId: string; tenantId: string; taskId: string; performedBy: string },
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
