import { randomUUID } from 'crypto';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { Sql } from '../../../inventory/application/services/stock-move';

function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export interface PickResult {
  orderItemId: string;
  inventoryItemId: string;
  cellId: string | null;
  lotNumber: string | null;
  quantity: number;
  pickedTotal: number;
}

/** Save one pick. The same command id does not insert a second row. */
export async function applyPick(
  sql: Sql,
  input: {
    commandId: string;
    tenantId: string;
    orderId: string;
    barcode: string;
    quantity: number;
    orderItemId?: string | null;
    inventoryItemId?: string | null;
    cellId?: string | null;
    lotNumber?: string | null;
  },
): Promise<PickResult> {
  const saved = list<PickResult>(
    await sql.query(
      `SELECT order_item_id AS "orderItemId", inventory_item_id AS "inventoryItemId",
              cell_id AS "cellId", lot_number AS "lotNumber", quantity
       FROM order_picks WHERE id = $1 AND tenant_id = $2`,
      [input.commandId, input.tenantId],
    ),
  );
  if (saved[0]) {
    return { ...saved[0], quantity: 0, pickedTotal: Number(saved[0].quantity) };
  }
  if (!Number.isInteger(input.quantity) || input.quantity < 1) {
    throw AppException.unprocessable('Pick quantity must be a positive integer');
  }
  const orders = list<{ status: string; warehouse_id: string }>(
    await sql.query(
      `SELECT status, warehouse_id FROM orders WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [input.orderId, input.tenantId],
    ),
  );
  const order = orders[0];
  if (!order) throw AppException.notFound('Order', input.orderId);
  if (order.status !== 'IN_PICKING') throw AppException.unprocessable('Order is not in picking');
  const code = input.barcode.trim();
  const lines = list<{
    id: string;
    product_id: string;
    requested_quantity: number | string;
    picked_quantity: number | string;
    sku: string;
    barcode: string | null;
  }>(
    await sql.query(
      `SELECT oi.id, oi.product_id, oi.requested_quantity, oi.picked_quantity, p.sku, p.barcode
       FROM order_items oi
       JOIN products p ON p.id = oi.product_id AND p.tenant_id = oi.tenant_id
       WHERE oi.order_id = $1 AND oi.tenant_id = $2
         AND ($3::uuid IS NULL OR oi.id = $3::uuid)
       ORDER BY oi.id
       FOR UPDATE`,
      [input.orderId, input.tenantId, input.orderItemId ?? null],
    ),
  );
  const line = lines.find((item) => item.sku === code || item.barcode === code);
  if (!line) throw AppException.unprocessable('Scan does not match an order line');
  const picked = Number(line.picked_quantity);
  const requested = Number(line.requested_quantity);
  if (picked + input.quantity > requested) {
    throw AppException.unprocessable('Pick quantity exceeds the line');
  }
  const stocks = list<{
    id: string;
    cell_id: string | null;
    lot_number: string | null;
    quantity: number | string;
  }>(
    await sql.query(
      `SELECT id, cell_id, lot_number, quantity FROM inventory_items
       WHERE tenant_id = $1 AND warehouse_id = $2 AND product_id = $3
         AND ($4::uuid IS NULL OR id = $4::uuid)
         AND ($5::uuid IS NULL OR cell_id = $5::uuid)
         AND ($6::varchar IS NULL OR lot_number = $6::varchar)
         AND quantity > 0
       ORDER BY id
       FOR UPDATE`,
      [
        input.tenantId,
        order.warehouse_id,
        line.product_id,
        input.inventoryItemId ?? null,
        input.cellId ?? null,
        input.lotNumber ?? null,
      ],
    ),
  );
  const stock = stocks[0];
  if (!stock) throw AppException.unprocessable('No stock matches the lot and cell');
  if (Number(stock.quantity) < input.quantity) {
    throw AppException.unprocessable('Pick quantity exceeds the stock');
  }
  await sql.query(
    `INSERT INTO order_picks (
       id, tenant_id, order_id, order_item_id, inventory_item_id, cell_id, lot_number, quantity, barcode
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      input.commandId,
      input.tenantId,
      input.orderId,
      line.id,
      stock.id,
      stock.cell_id,
      stock.lot_number,
      input.quantity,
      code,
    ],
  );
  await sql.query(`UPDATE order_items SET picked_quantity = picked_quantity + $1 WHERE id = $2`, [
    input.quantity,
    line.id,
  ]);
  return {
    orderItemId: line.id,
    inventoryItemId: stock.id,
    cellId: stock.cell_id,
    lotNumber: stock.lot_number,
    quantity: input.quantity,
    pickedTotal: picked + input.quantity,
  };
}

/** Deduct the picked quantity once. An incomplete order ships only when partial ship is allowed. */
export async function applyShip(
  sql: Sql,
  input: {
    commandId: string;
    tenantId: string;
    orderId: string;
    allowPartial: boolean;
    performedBy: string;
  },
): Promise<{ deducted: number; status: string }> {
  const existing = list<{ deducted: number | string }>(
    await sql.query(`SELECT deducted FROM order_shipments WHERE id = $1 AND tenant_id = $2`, [
      input.commandId,
      input.tenantId,
    ]),
  );
  if (existing[0]) return { deducted: 0, status: 'SHIPPED' };
  const orders = list<{ status: string; type: string; warehouse_id: string }>(
    await sql.query(
      `SELECT status, type, warehouse_id FROM orders WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [input.orderId, input.tenantId],
    ),
  );
  const order = orders[0];
  if (!order) throw AppException.notFound('Order', input.orderId);
  if (order.status === 'SHIPPED') throw AppException.unprocessable('Order is already shipped');
  if (!['IN_PICKING', 'PICKED', 'PACKED'].includes(order.status)) {
    throw AppException.unprocessable('Order cannot be shipped from this status');
  }
  const totals = list<{ requested: number | string; picked: number | string }>(
    await sql.query(
      `SELECT COALESCE(SUM(requested_quantity),0) AS requested, COALESCE(SUM(picked_quantity),0) AS picked
       FROM order_items WHERE order_id = $1 AND tenant_id = $2`,
      [input.orderId, input.tenantId],
    ),
  );
  const requested = Number(totals[0]?.requested ?? 0);
  const picked = Number(totals[0]?.picked ?? 0);
  if (requested < 1 || picked < 1 || (picked < requested && !input.allowPartial)) {
    throw AppException.unprocessable('Incomplete order cannot be shipped');
  }
  const picks = list<{ inventory_item_id: string; quantity: number | string }>(
    await sql.query(
      `SELECT inventory_item_id, SUM(quantity) AS quantity FROM order_picks
       WHERE order_id = $1 AND tenant_id = $2 GROUP BY inventory_item_id ORDER BY inventory_item_id`,
      [input.orderId, input.tenantId],
    ),
  );
  for (const pick of picks) {
    const deduct = Number(pick.quantity);
    const rows = list<{
      id: string;
      quantity: number | string;
      reserved_quantity: number | string;
    }>(
      await sql.query(
        `SELECT id, quantity, reserved_quantity FROM inventory_items
         WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [pick.inventory_item_id, input.tenantId],
      ),
    );
    const stock = rows[0];
    if (!stock || Number(stock.quantity) < deduct) {
      throw AppException.unprocessable('Pick quantity exceeds the stock');
    }
    const release = Math.min(Number(stock.reserved_quantity), requested);
    await sql.query(
      `UPDATE inventory_items
       SET quantity = quantity - $1,
           reserved_quantity = GREATEST(reserved_quantity - $2, 0)
       WHERE id = $3 AND tenant_id = $4 AND quantity >= $1`,
      [deduct, release, stock.id, input.tenantId],
    );
    await sql.query(
      `INSERT INTO inventory_movements (
         id, tenant_id, warehouse_id, product_id, inventory_item_id, from_cell_id,
         type, status, quantity, performed_by, completed_at
       )
       SELECT $1, tenant_id, warehouse_id, product_id, id, cell_id, 'OUTBOUND', 'COMPLETED', $2, $3, now()
       FROM inventory_items WHERE id = $4`,
      [randomUUID(), deduct, input.performedBy, stock.id],
    );
  }
  await sql.query(
    `INSERT INTO order_shipments (id, tenant_id, order_id, deducted, partial) VALUES ($1,$2,$3,$4,$5)`,
    [input.commandId, input.tenantId, input.orderId, picked, picked < requested],
  );
  const updated = list<{ id: string }>(
    await sql.query(
      `UPDATE orders SET status = 'SHIPPED', shipped_at = now()
       WHERE id = $1 AND tenant_id = $2 AND status = $3 RETURNING id`,
      [input.orderId, input.tenantId, order.status],
    ),
  );
  if (!updated.length) throw AppException.conflict('Order changed since it was read');
  return { deducted: picked, status: 'SHIPPED' };
}
