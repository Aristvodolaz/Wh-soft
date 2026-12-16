import { randomUUID } from 'crypto';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { Sql } from './stock-move';
import { planReceipt } from './receive-plan';

interface ReceiptRow {
  id: string;
  inventory_item_id: string | null;
  accepted: number | string;
  discrepancy: number | string;
  expected_quantity: number | string;
}

function list<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export interface ReceiptResult {
  expected: number;
  received: number;
  accepted: number;
  discrepancy: number;
  inventoryItemId: string | null;
  placed: number;
}

/** Confirm stays a status change. This command writes the counted units once. */
export async function applyReceipt(
  sql: Sql,
  input: {
    commandId: string;
    tenantId: string;
    orderId: string;
    orderItemId: string;
    warehouseId: string;
    actualQuantity: number;
    lotNumber?: string | null;
    expiryDate?: string | null;
    serialNumber?: string | null;
    performedBy: string;
  },
): Promise<ReceiptResult> {
  const existing = list<ReceiptRow>(
    await sql.query(
      `SELECT id, inventory_item_id, accepted, discrepancy, expected_quantity
       FROM inbound_receipts WHERE id = $1 AND tenant_id = $2`,
      [input.commandId, input.tenantId],
    ),
  );
  if (existing[0]) {
    return {
      expected: Number(existing[0].expected_quantity),
      received: Number(existing[0].expected_quantity) - Number(existing[0].discrepancy),
      accepted: 0,
      discrepancy: Number(existing[0].discrepancy),
      inventoryItemId: existing[0].inventory_item_id,
      placed: 0,
    };
  }

  const orders = list<{ id: string; status: string; type: string }>(
    await sql.query(
      `SELECT id, status, type FROM orders WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [input.orderId, input.tenantId],
    ),
  );
  const order = orders[0];
  if (!order) throw AppException.notFound('Order', input.orderId);
  if (order.type !== 'INBOUND')
    throw AppException.unprocessable('Only an inbound supply can be received');
  if (order.status !== 'CONFIRMED') {
    throw AppException.unprocessable('Confirm the supply before receiving');
  }
  const lines = list<{ id: string; product_id: string; requested_quantity: number | string }>(
    await sql.query(
      `SELECT id, product_id, requested_quantity FROM order_items
       WHERE id = $1 AND order_id = $2 AND tenant_id = $3 FOR UPDATE`,
      [input.orderItemId, input.orderId, input.tenantId],
    ),
  );
  const line = lines[0];
  if (!line) throw AppException.notFound('OrderItem', input.orderItemId);
  const already = list<{ received: number | string }>(
    await sql.query(
      `SELECT COALESCE(SUM(accepted), 0) AS received FROM inbound_receipts
       WHERE order_item_id = $1 AND tenant_id = $2`,
      [input.orderItemId, input.tenantId],
    ),
  );
  const plan = planReceipt({
    expected: Number(line.requested_quantity),
    actual: input.actualQuantity,
    receivedSoFar: Number(already[0]?.received ?? 0),
  });
  if (input.serialNumber && plan.accepted !== 1) {
    throw AppException.unprocessable('A serial is one unit');
  }
  let inventoryItemId: string | null = null;
  if (plan.accepted > 0) {
    inventoryItemId = randomUUID();
    await sql.query(
      `INSERT INTO inventory_items (
         id, tenant_id, warehouse_id, product_id, cell_id, quantity, reserved_quantity,
         lot_number, serial_number, expiry_date
       ) VALUES ($1,$2,$3,$4,NULL,$5,0,$6,$7,$8)`,
      [
        inventoryItemId,
        input.tenantId,
        input.warehouseId,
        line.product_id,
        plan.accepted,
        input.lotNumber ?? null,
        input.serialNumber ?? null,
        input.expiryDate ?? null,
      ],
    );
    await sql.query(
      `INSERT INTO inventory_movements (
         id, tenant_id, warehouse_id, product_id, inventory_item_id, to_cell_id,
         type, status, quantity, performed_by, completed_at, lot_number, serial_number, expiry_date
       ) VALUES ($1,$2,$3,$4,$5,NULL,'INBOUND','COMPLETED',$6,$7,now(),$8,$9,$10)`,
      [
        randomUUID(),
        input.tenantId,
        input.warehouseId,
        line.product_id,
        inventoryItemId,
        plan.accepted,
        input.performedBy,
        input.lotNumber ?? null,
        input.serialNumber ?? null,
        input.expiryDate ?? null,
      ],
    );
  }
  await sql.query(
    `INSERT INTO inbound_receipts (
       id, tenant_id, order_id, order_item_id, inventory_item_id, expected_quantity, accepted, discrepancy
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [
      input.commandId,
      input.tenantId,
      input.orderId,
      input.orderItemId,
      inventoryItemId,
      Number(line.requested_quantity),
      plan.accepted,
      plan.discrepancy,
    ],
  );
  return {
    expected: Number(line.requested_quantity),
    received: Number(already[0]?.received ?? 0) + plan.accepted,
    accepted: plan.accepted,
    discrepancy: plan.discrepancy,
    inventoryItemId,
    placed: 0,
  };
}

/** Move received units into a cell without changing their quantity. */
export async function applyPlace(
  sql: Sql,
  input: { tenantId: string; warehouseId: string; inventoryItemId: string; cellId: string },
): Promise<{ quantity: number; cellId: string }> {
  const items = list<{ id: string; quantity: number | string; product_id: string }>(
    await sql.query(
      `SELECT id, quantity, product_id FROM inventory_items WHERE id = $1 AND tenant_id = $2 AND warehouse_id = $3 FOR UPDATE`,
      [input.inventoryItemId, input.tenantId, input.warehouseId],
    ),
  );
  const item = items[0];
  if (!item) throw AppException.notFound('InventoryItem', input.inventoryItemId);
  const quantity = Number(item.quantity);
  const cells = list<{
    id: string;
    is_active: boolean;
    max_weight: string | null;
    max_volume: string | null;
  }>(
    await sql.query(
      `SELECT id, is_active, max_weight, max_volume FROM cells
       WHERE id = $1 AND tenant_id = $2 AND warehouse_id = $3 FOR UPDATE`,
      [input.cellId, input.tenantId, input.warehouseId],
    ),
  );
  const cell = cells[0];
  if (!cell) throw AppException.notFound('Cell', input.cellId);
  if (!cell.is_active) throw AppException.unprocessable('Cell is inactive');
  const products = list<{ weight: string | null; volume: string | null }>(
    await sql.query(`SELECT weight, volume FROM products WHERE id = $1 AND tenant_id = $2`, [
      item.product_id,
      input.tenantId,
    ]),
  );
  const weight = products[0]?.weight == null ? 0 : Number(products[0].weight);
  const volume = products[0]?.volume == null ? 0 : Number(products[0].volume);
  const totals = list<{ weight: string; volume: string }>(
    await sql.query(
      `SELECT COALESCE(SUM(i.quantity * COALESCE(p.weight, 0)), 0) AS weight,
              COALESCE(SUM(i.quantity * COALESCE(p.volume, 0)), 0) AS volume
       FROM inventory_items i
       JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
       WHERE i.cell_id = $1 AND i.tenant_id = $2 AND i.id <> $3 AND i.quantity > 0`,
      [input.cellId, input.tenantId, input.inventoryItemId],
    ),
  );
  const nextWeight = Number(totals[0]?.weight ?? 0) + quantity * weight;
  const nextVolume = Number(totals[0]?.volume ?? 0) + quantity * volume;
  if (cell.max_weight != null && nextWeight > Number(cell.max_weight)) {
    throw AppException.unprocessable('Destination cell weight capacity exceeded');
  }
  if (cell.max_volume != null && nextVolume > Number(cell.max_volume)) {
    throw AppException.unprocessable('Destination cell volume capacity exceeded');
  }
  await sql.query(`UPDATE inventory_items SET cell_id = $1 WHERE id = $2 AND tenant_id = $3`, [
    input.cellId,
    input.inventoryItemId,
    input.tenantId,
  ]);
  const after = list<{ quantity: number | string }>(
    await sql.query(`SELECT quantity FROM inventory_items WHERE id = $1`, [input.inventoryItemId]),
  );
  if (Number(after[0]?.quantity) !== quantity) {
    throw AppException.unprocessable('Placement changed the quantity');
  }
  return { quantity, cellId: input.cellId };
}
