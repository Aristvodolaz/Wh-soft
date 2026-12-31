import { AppException } from '../../../../shared/exceptions/app.exception';
import { Sql } from '../../../inventory/application/services/stock-move';

/**
 * Tasks that the order and stock commands create and close by themselves. Everything here runs inside
 * the caller's transaction, so a rolled back command leaves no task behind.
 *  - confirmed supply     → RECEIVE per order line
 *  - goods on the dock    → PUT_AWAY per receipt (no cell yet, or a cell of a RECEIVING zone)
 *  - confirmed outbound   → PICK per reservation (the lot FIFO/FEFO chose)
 *  - fully picked order   → SHIP for the picked units not shipped yet
 * The same work can be done from the web without the task; then the task is closed or reduced, so nobody
 * is sent to do it twice. Lock order everywhere: order, task, inventory item.
 */
const OPEN = `('PENDING','ASSIGNED','IN_PROGRESS')`;

interface OpenTask {
  id: string;
  quantity: number;
  item: string | null;
}

export async function createOrderTasks(
  sql: Sql,
  input: { tenantId: string; orderId: string },
): Promise<void> {
  await sql.query(
    `INSERT INTO tasks (tenant_id, warehouse_id, order_id, type, title, product_id, quantity, metadata)
     SELECT o.tenant_id, o.warehouse_id, o.id, 'RECEIVE'::task_type_enum,
            left('Приёмка ' || o.order_number || ': ' || p.sku, 255), oi.product_id, oi.requested_quantity,
            jsonb_build_object('source', 'order', 'orderItemId', oi.id, 'orderNumber', o.order_number,
                               'sku', p.sku, 'barcode', COALESCE(p.barcode, p.sku))
     FROM orders o
     JOIN order_items oi ON oi.order_id = o.id AND oi.tenant_id = o.tenant_id
     JOIN products p ON p.id = oi.product_id AND p.tenant_id = oi.tenant_id
     WHERE o.id = $1 AND o.tenant_id = $2 AND o.type = 'INBOUND'`,
    [input.orderId, input.tenantId],
  );
  await sql.query(
    `INSERT INTO tasks (tenant_id, warehouse_id, order_id, type, title, product_id, quantity, from_cell_id, metadata)
     SELECT o.tenant_id, o.warehouse_id, o.id, 'PICK'::task_type_enum,
            left('Отбор ' || o.order_number || ': ' || p.sku || COALESCE(' из ' || c.code, ''), 255),
            i.product_id, r.quantity, i.cell_id,
            jsonb_strip_nulls(jsonb_build_object(
              'source', 'order', 'orderItemId', r.order_item_id, 'orderNumber', o.order_number,
              'inventoryItemId', i.id, 'sku', p.sku, 'barcode', COALESCE(p.barcode, p.sku),
              'fromCellCode', c.code, 'lotNumber', i.lot_number, 'serialNumber', i.serial_number,
              'expiryDate', i.expiry_date))
     FROM orders o
     JOIN order_reservations r ON r.order_id = o.id AND r.tenant_id = o.tenant_id AND r.released = false
     JOIN inventory_items i ON i.id = r.inventory_item_id AND i.tenant_id = r.tenant_id
     JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
     LEFT JOIN cells c ON c.id = i.cell_id AND c.tenant_id = i.tenant_id
     WHERE o.id = $1 AND o.tenant_id = $2 AND r.quantity > 0`,
    [input.orderId, input.tenantId],
  );
}

/** Closes, reduces or adds order tasks after a command changed the order. Caller holds the order row lock. */
export async function syncOrderTasks(
  sql: Sql,
  input: {
    tenantId: string;
    orderId: string;
    performedBy: string | null;
    inventoryItemId?: string | null;
  },
): Promise<void> {
  const [order] = (await sql.query(`SELECT status FROM orders WHERE id = $1 AND tenant_id = $2`, [
    input.orderId,
    input.tenantId,
  ])) as Array<{ status: string }>;
  if (!order) return;
  if (order.status === 'CANCELLED') {
    await cancelOrderTasks(sql, input);
    return;
  }

  const supply = (await sql.query(
    `SELECT oi.id, CASE WHEN bool_or(r.closes_line) THEN 0 ELSE GREATEST(oi.requested_quantity - COALESCE(SUM(r.accepted), 0), 0) END::int AS left_to_receive
     FROM order_items oi
     LEFT JOIN inbound_receipts r ON r.order_item_id = oi.id AND r.tenant_id = oi.tenant_id
     WHERE oi.tenant_id = $1 AND oi.order_id = $2 AND EXISTS (
       SELECT 1 FROM tasks t WHERE t.tenant_id = $1 AND t.order_id = $2 AND t.type = 'RECEIVE'
         AND t.status IN ${OPEN} AND t.metadata->>'orderItemId' = oi.id::text)
     GROUP BY oi.id ORDER BY oi.id`,
    [input.tenantId, input.orderId],
  )) as Array<{ id: string; left_to_receive: number }>;
  for (const line of supply) {
    const receipts = await openTasks(
      sql,
      `order_id = $2 AND type = 'RECEIVE' AND metadata->>'orderItemId' = $3`,
      [input.tenantId, input.orderId, line.id],
    );
    await reduceTasks(sql, input, receipts, Number(line.left_to_receive));
  }

  const lines = (await sql.query(
    `SELECT id, requested_quantity - picked_quantity AS left_to_pick FROM order_items oi
     WHERE tenant_id = $1 AND order_id = $2 AND EXISTS (
       SELECT 1 FROM tasks t WHERE t.tenant_id = $1 AND t.order_id = $2 AND t.type = 'PICK'
         AND t.status IN ${OPEN} AND t.metadata->>'orderItemId' = oi.id::text)
     ORDER BY id`,
    [input.tenantId, input.orderId],
  )) as Array<{ id: string; left_to_pick: number }>;
  for (const line of lines) {
    const picks = await openTasks(
      sql,
      `order_id = $2 AND type = 'PICK' AND metadata->>'orderItemId' = $3`,
      [input.tenantId, input.orderId, line.id],
    );
    // The pick was taken from this lot, so its own task goes first.
    picks.sort(
      (a, b) => Number(b.item === input.inventoryItemId) - Number(a.item === input.inventoryItemId),
    );
    await reduceTasks(sql, input, picks, Number(line.left_to_pick));
  }

  const [{ to_ship }] = (await sql.query(
    `SELECT COALESCE(SUM(quantity - shipped_quantity), 0)::int AS to_ship
     FROM order_picks WHERE tenant_id = $1 AND order_id = $2`,
    [input.tenantId, input.orderId],
  )) as Array<{ to_ship: number }>;
  const wanted = ['PICKED', 'IN_PACKING', 'PACKED'].includes(order.status) ? to_ship : 0;
  const ships = await openTasks(sql, `order_id = $2 AND type = 'SHIP'`, [
    input.tenantId,
    input.orderId,
  ]);
  if (ships.length > 0) {
    await reduceTasks(sql, input, ships, wanted);
  } else if (wanted > 0) {
    await sql.query(
      `INSERT INTO tasks (tenant_id, warehouse_id, order_id, type, title, quantity, metadata)
       SELECT tenant_id, warehouse_id, id, 'SHIP'::task_type_enum, left('Отгрузка ' || order_number, 255), $3,
              jsonb_build_object('source', 'order', 'orderNumber', order_number)
       FROM orders WHERE id = $2 AND tenant_id = $1`,
      [input.tenantId, input.orderId, wanted],
    );
  }
}

/** The order is cancelled or its remainder closed. Goods already received still have to be put away: PUT_AWAY stays. */
export async function cancelOrderTasks(
  sql: Sql,
  input: { tenantId: string; orderId: string },
): Promise<void> {
  await sql.query(
    `UPDATE tasks SET status = 'CANCELLED'
     WHERE tenant_id = $1 AND order_id = $2 AND status IN ${OPEN}
       AND type IN ('RECEIVE','PICK','PACK','SHIP')`,
    [input.tenantId, input.orderId],
  );
}

/** Received goods that stand on the dock need a put-away. A receipt straight into storage does not. */
export async function createPutAwayTask(
  sql: Sql,
  input: { tenantId: string; inventoryItemId: string; quantity: number; orderId?: string | null },
): Promise<void> {
  await sql.query(
    `INSERT INTO tasks (tenant_id, warehouse_id, order_id, type, title, product_id, quantity, from_cell_id, metadata)
     SELECT i.tenant_id, i.warehouse_id, $4::uuid, 'PUT_AWAY'::task_type_enum,
            left('Размещение ' || p.sku || COALESCE(' из ' || c.code, ''), 255), i.product_id, $3, i.cell_id,
            jsonb_strip_nulls(jsonb_build_object(
              'source', 'receipt', 'inventoryItemId', i.id, 'sku', p.sku, 'barcode', COALESCE(p.barcode, p.sku),
              'lotNumber', i.lot_number, 'serialNumber', i.serial_number, 'expiryDate', i.expiry_date))
     FROM inventory_items i
     JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
     LEFT JOIN cells c ON c.id = i.cell_id AND c.tenant_id = i.tenant_id
     LEFT JOIN zones z ON z.id = c.zone_id AND z.tenant_id = c.tenant_id
     WHERE i.id = $2 AND i.tenant_id = $1 AND (i.cell_id IS NULL OR z.type = 'RECEIVING')`,
    [input.tenantId, input.inventoryItemId, input.quantity, input.orderId ?? null],
  );
}

/** Takes the task locks before the item lock, in the order completeTask uses. */
export async function lockItemTasks(
  sql: Sql,
  tenantId: string,
  inventoryItemId: string,
): Promise<void> {
  await openTasks(sql, `type IN ('PUT_AWAY','PICK') AND metadata->>'inventoryItemId' = $2`, [
    tenantId,
    inventoryItemId,
  ]);
}

/**
 * The same for a command on a whole order: the order row, its tasks, and only then the stock rows.
 * NO KEY: a second update of a task in one transaction re-checks its order_id and takes KEY SHARE on the order.
 */
export async function lockOrderTasks(sql: Sql, tenantId: string, orderId: string): Promise<void> {
  await sql.query(`SELECT id FROM orders WHERE id = $1 AND tenant_id = $2 FOR NO KEY UPDATE`, [
    orderId,
    tenantId,
  ]);
  await openTasks(sql, `order_id = $2`, [tenantId, orderId]);
}

/**
 * An order on an open loading task neither leaves nor is cancelled: the worker is still putting it into the vehicle.
 * Caller holds the order row lock, and creating a loading task takes the same one.
 */
export async function assertNotBeingLoaded(
  sql: Sql,
  tenantId: string,
  orderId: string,
): Promise<void> {
  const [task] = (await sql.query(
    `SELECT t.title FROM tasks t JOIN orders o ON o.id = $2 AND o.tenant_id = $1
     WHERE t.tenant_id = $1 AND t.warehouse_id = o.warehouse_id AND t.completed_at IS NULL
       AND t.type = 'LOAD' AND t.status IN ${OPEN} AND jsonb_exists(t.metadata->'orderIds', o.id::text)
     LIMIT 1`,
    [tenantId, orderId],
  )) as Array<{ title: string }>;
  if (task) {
    throw AppException.conflict(
      `Заказ ещё грузят. Сначала завершите или отмените задание «${task.title}»`,
    );
  }
}

/** After stock moved: put-away tasks keep only what is still on the dock, pick tasks follow the lot to its cell. */
export async function syncItemTasks(
  sql: Sql,
  input: { tenantId: string; inventoryItemId: string; performedBy: string | null },
): Promise<void> {
  await sql.query(
    `UPDATE tasks t SET from_cell_id = i.cell_id,
            metadata = CASE WHEN t.type = 'PICK' AND c.code IS NOT NULL
                            THEN t.metadata || jsonb_build_object('fromCellCode', c.code) ELSE t.metadata END
     FROM inventory_items i LEFT JOIN cells c ON c.id = i.cell_id AND c.tenant_id = i.tenant_id
     WHERE i.id = $2 AND i.tenant_id = $1 AND t.tenant_id = $1 AND t.type IN ('PUT_AWAY','PICK')
       AND t.status IN ${OPEN} AND t.metadata->>'inventoryItemId' = i.id::text
       AND t.from_cell_id IS DISTINCT FROM i.cell_id`,
    [input.tenantId, input.inventoryItemId],
  );
  const putAways = await openTasks(sql, `type = 'PUT_AWAY' AND metadata->>'inventoryItemId' = $2`, [
    input.tenantId,
    input.inventoryItemId,
  ]);
  if (putAways.length === 0) return;
  const [dock] = (await sql.query(
    `SELECT i.quantity FROM inventory_items i
     LEFT JOIN cells c ON c.id = i.cell_id AND c.tenant_id = i.tenant_id
     LEFT JOIN zones z ON z.id = c.zone_id AND z.tenant_id = c.tenant_id
     WHERE i.id = $2 AND i.tenant_id = $1 AND (i.cell_id IS NULL OR z.type = 'RECEIVING')`,
    [input.tenantId, input.inventoryItemId],
  )) as Array<{ quantity: number }>;
  await reduceTasks(sql, input, putAways, Number(dock?.quantity ?? 0));
}

/** A worker did less than the task asked for: the rest stays as a free task instead of being forgotten. */
export async function createRemainderTask(
  sql: Sql,
  input: { tenantId: string; taskId: string; quantity: number },
): Promise<void> {
  await sql.query(
    `INSERT INTO tasks (tenant_id, warehouse_id, order_id, type, priority, title, description, product_id,
                        quantity, from_cell_id, to_cell_id, due_at, metadata)
     SELECT tenant_id, warehouse_id, order_id, type, priority, title, description, product_id,
            $3, from_cell_id, to_cell_id, due_at, metadata
     FROM tasks WHERE id = $2 AND tenant_id = $1`,
    [input.tenantId, input.taskId, input.quantity],
  );
}

async function openTasks(sql: Sql, where: string, params: unknown[]): Promise<OpenTask[]> {
  return (await sql.query(
    `SELECT id, COALESCE(quantity, 0) AS quantity, metadata->>'inventoryItemId' AS item FROM tasks
     WHERE tenant_id = $1 AND status IN ${OPEN} AND ${where}
     ORDER BY id FOR UPDATE`,
    params,
  )) as OpenTask[];
}

/** Closes or shortens tasks until together they ask for at most `wanted` units. */
async function reduceTasks(
  sql: Sql,
  input: { tenantId: string; performedBy: string | null },
  tasks: OpenTask[],
  wanted: number,
): Promise<void> {
  let excess = tasks.reduce((sum, task) => sum + Number(task.quantity), 0) - wanted;
  for (const task of tasks) {
    if (excess <= 0) return;
    const cut = Math.min(excess, Number(task.quantity));
    excess -= cut;
    if (cut < Number(task.quantity)) {
      await sql.query(
        `UPDATE tasks SET quantity = quantity - $3 WHERE id = $2 AND tenant_id = $1`,
        [input.tenantId, task.id, cut],
      );
      continue;
    }
    // A worker who did not do the work must not get it into the personal norm: their task is cancelled.
    await sql.query(
      `UPDATE tasks
       SET status = (CASE WHEN assigned_to IS NULL OR assigned_to = $3::uuid THEN 'COMPLETED' ELSE 'CANCELLED' END)::task_status_enum,
           completed_at = CASE WHEN assigned_to IS NULL OR assigned_to = $3::uuid THEN now() END,
           notes = COALESCE(notes, 'Закрыто автоматически: работа проведена без этого задания')
       WHERE id = $2 AND tenant_id = $1`,
      [input.tenantId, task.id, input.performedBy],
    );
  }
}
