import { randomUUID } from 'crypto';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { lockMoveRows, Sql } from './stock-move';
import { planReceipt } from './receive-plan';

interface ReceiptRow {
  id: string;
  order_item_id: string;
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

/** Confirm stays a status change. Each command writes its counted units once; a line may take several. */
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
    /** Receive straight into this cell. Without it the units stay unplaced until applyPlace. */
    cellId?: string | null;
    /** Nothing more will come on this line: what is missing is its shortage. */
    closeLine?: boolean;
    performedBy: string;
  },
): Promise<ReceiptResult> {
  // The order row first: two sends of one command wait for each other, and the second finds the first receipt.
  const orders = list<{ id: string; status: string; type: string; warehouse_id: string }>(
    await sql.query(
      `SELECT id, status, type, warehouse_id FROM orders WHERE id = $1 AND tenant_id = $2 FOR NO KEY UPDATE`,
      [input.orderId, input.tenantId],
    ),
  );
  const order = orders[0];
  if (!order) throw AppException.notFound('Order', input.orderId);
  const existing = list<ReceiptRow>(
    await sql.query(
      `SELECT id, order_item_id, inventory_item_id, accepted, discrepancy, expected_quantity
       FROM inbound_receipts WHERE id = $1 AND tenant_id = $2`,
      [input.commandId, input.tenantId],
    ),
  );
  if (existing[0]) {
    if (existing[0].order_item_id !== input.orderItemId) {
      throw AppException.conflict('Command id was already used for another order');
    }
    return {
      expected: Number(existing[0].expected_quantity),
      received: Number(existing[0].expected_quantity) - Number(existing[0].discrepancy),
      accepted: 0,
      discrepancy: Number(existing[0].discrepancy),
      inventoryItemId: existing[0].inventory_item_id,
      placed: 0,
    };
  }

  if (order.warehouse_id !== input.warehouseId) {
    throw AppException.unprocessable('The supply belongs to another warehouse');
  }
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
  const already = list<{ received: number | string; closed: boolean }>(
    await sql.query(
      `SELECT COALESCE(SUM(accepted), 0) AS received, COALESCE(bool_or(closes_line), false) AS closed
       FROM inbound_receipts
       WHERE order_item_id = $1 AND tenant_id = $2`,
      [input.orderItemId, input.tenantId],
    ),
  );
  if (already[0]?.closed) {
    throw AppException.unprocessable(
      'Строка поставки закрыта с недостачей: больше по ней не принимают',
    );
  }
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
    await assertSerialIsNew(sql, { ...input, productId: line.product_id });
    if (input.cellId) {
      await assertCellAccepts(sql, {
        tenantId: input.tenantId,
        warehouseId: input.warehouseId,
        cellId: input.cellId,
        productId: line.product_id,
        quantity: plan.accepted,
      });
    }
    // The same goods may already lie there (an earlier supply): add to that balance row.
    const saved = list<{ id: string }>(
      await sql.query(
        `INSERT INTO inventory_items (
         id, tenant_id, warehouse_id, product_id, cell_id, quantity, reserved_quantity,
         lot_number, serial_number, expiry_date
       ) VALUES ($1,$2,$3,$4,$9,$5,0,$6,$7,$8)
       ON CONFLICT (
         tenant_id, warehouse_id, product_id,
         COALESCE(cell_id, '00000000-0000-0000-0000-000000000000'::uuid),
         COALESCE(lot_number, ''), COALESCE(serial_number, ''), COALESCE(expiry_date, DATE '0001-01-01')
       ) DO UPDATE SET quantity = inventory_items.quantity + EXCLUDED.quantity
       RETURNING id`,
        [
          randomUUID(),
          input.tenantId,
          input.warehouseId,
          line.product_id,
          plan.accepted,
          input.lotNumber ?? null,
          input.serialNumber ?? null,
          input.expiryDate ?? null,
          input.cellId ?? null,
        ],
      ),
    );
    inventoryItemId = saved[0].id;
    if (input.cellId) await markOccupied(sql, input.tenantId, input.cellId);
    await sql.query(
      `INSERT INTO inventory_movements (
         id, tenant_id, warehouse_id, product_id, inventory_item_id, to_cell_id,
         type, status, quantity, performed_by, completed_at, lot_number, serial_number, expiry_date
       ) VALUES ($1,$2,$3,$4,$5,$11,'INBOUND','COMPLETED',$6,$7,now(),$8,$9,$10)`,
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
        input.cellId ?? null,
      ],
    );
  }
  await sql.query(
    `INSERT INTO inbound_receipts (
       id, tenant_id, order_id, order_item_id, inventory_item_id, expected_quantity, accepted, discrepancy,
       closes_line, performed_by
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      input.commandId,
      input.tenantId,
      input.orderId,
      input.orderItemId,
      inventoryItemId,
      Number(line.requested_quantity),
      plan.accepted,
      plan.discrepancy,
      input.closeLine === true,
      input.performedBy,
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

/**
 * A worker refused the rest of a receiving task: the goods still missing go to the receipt history with the
 * reason. The line is not closed for good, because the reason may be a full cell and not a shortage: a manager
 * may still receive it or close it. Caller holds the order row lock.
 */
export async function recordReceiptRefusal(
  sql: Sql,
  input: {
    id: string;
    tenantId: string;
    orderId: string;
    orderItemId?: string | null;
    productId?: string | null;
    note?: string | null;
    performedBy: string;
  },
): Promise<void> {
  await sql.query(
    `INSERT INTO inbound_receipts (id, tenant_id, order_id, order_item_id, expected_quantity, accepted, discrepancy,
                                   note, performed_by)
     SELECT $1, line.tenant_id, line.order_id, line.id, line.requested_quantity, 0, line.missing, $6, $7
     FROM (
       SELECT oi.tenant_id, oi.order_id, oi.id, oi.requested_quantity, count(*) OVER () AS matches,
              oi.requested_quantity - COALESCE(r.received, 0) AS missing, COALESCE(r.closed, false) AS closed
       FROM order_items oi
       LEFT JOIN LATERAL (
         SELECT SUM(accepted)::int AS received, bool_or(closes_line) AS closed
         FROM inbound_receipts WHERE order_item_id = oi.id AND tenant_id = oi.tenant_id
       ) r ON true
       WHERE oi.tenant_id = $2 AND oi.order_id = $3
         AND CASE WHEN $4::uuid IS NULL THEN oi.product_id = $5::uuid ELSE oi.id = $4::uuid END
     ) line
     WHERE line.matches = 1 AND line.missing > 0 AND NOT line.closed`,
    [
      input.id,
      input.tenantId,
      input.orderId,
      input.orderItemId ?? null,
      input.productId ?? null,
      input.note ?? null,
      input.performedBy,
    ],
  );
}

/**
 * A serial is unique in the tenant: say so instead of failing on the unique index. Only the emptied row
 * of the very same goods in the same place can take the unit back.
 */
export async function assertSerialIsNew(
  sql: Sql,
  input: {
    tenantId: string;
    warehouseId: string;
    productId: string;
    cellId?: string | null;
    lotNumber?: string | null;
    serialNumber?: string | null;
    expiryDate?: string | null;
  },
): Promise<void> {
  if (!input.serialNumber) return;
  const known = await sql.query(
    `SELECT 1 FROM inventory_items
     WHERE tenant_id = $1 AND serial_number = $2 AND NOT (
       quantity = 0 AND warehouse_id = $3 AND product_id = $4 AND cell_id IS NOT DISTINCT FROM $5::uuid
       AND lot_number IS NOT DISTINCT FROM $6 AND expiry_date IS NOT DISTINCT FROM $7::date)`,
    [
      input.tenantId,
      input.serialNumber,
      input.warehouseId,
      input.productId,
      input.cellId ?? null,
      input.lotNumber ?? null,
      input.expiryDate ?? null,
    ],
  );
  if (known.length > 0) {
    throw AppException.conflict(`Серийный номер ${input.serialNumber} уже есть в учёте`);
  }
}

/** Locks the cell and refuses it when it is missing, inactive or would exceed its weight or volume. */
export async function assertCellAccepts(
  sql: Sql,
  input: {
    tenantId: string;
    warehouseId: string;
    cellId: string;
    productId: string;
    quantity: number;
    /** An item already counted in the cell that is being placed again. */
    exceptItemId?: string;
  },
): Promise<void> {
  // Rows before the cell, as every stock command does. A placed item has locked its rows already.
  if (!input.exceptItemId) {
    await sql.query(
      `SELECT id FROM inventory_items
       WHERE tenant_id = $1 AND warehouse_id = $2 AND product_id = $3 AND cell_id = $4 ORDER BY id FOR UPDATE`,
      [input.tenantId, input.warehouseId, input.productId, input.cellId],
    );
  }
  // NO KEY: a foreign key check holds KEY SHARE on the cell, and two of them could not both upgrade to FOR UPDATE.
  const cells = list<{
    id: string;
    is_active: boolean;
    max_weight: string | null;
    max_volume: string | null;
  }>(
    await sql.query(
      `SELECT id, is_active, max_weight, max_volume FROM cells
       WHERE id = $1 AND tenant_id = $2 AND warehouse_id = $3 FOR NO KEY UPDATE`,
      [input.cellId, input.tenantId, input.warehouseId],
    ),
  );
  const cell = cells[0];
  if (!cell) throw AppException.notFound('Cell', input.cellId);
  if (!cell.is_active) throw AppException.unprocessable('Cell is inactive');
  const products = list<{ weight: string | null; volume: string | null }>(
    await sql.query(`SELECT weight, volume FROM products WHERE id = $1 AND tenant_id = $2`, [
      input.productId,
      input.tenantId,
    ]),
  );
  const totals = list<{ weight: string; volume: string }>(
    await sql.query(
      `SELECT COALESCE(SUM(i.quantity * COALESCE(p.weight, 0)), 0) AS weight,
              COALESCE(SUM(i.quantity * COALESCE(p.volume, 0)), 0) AS volume
       FROM inventory_items i
       JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
       WHERE i.cell_id = $1 AND i.tenant_id = $2 AND i.id IS DISTINCT FROM $3::uuid AND i.quantity > 0`,
      [input.cellId, input.tenantId, input.exceptItemId ?? null],
    ),
  );
  const nextWeight =
    Number(totals[0]?.weight ?? 0) + input.quantity * Number(products[0]?.weight ?? 0);
  const nextVolume =
    Number(totals[0]?.volume ?? 0) + input.quantity * Number(products[0]?.volume ?? 0);
  if (cell.max_weight != null && nextWeight > Number(cell.max_weight)) {
    throw AppException.unprocessable('Destination cell weight capacity exceeded');
  }
  if (cell.max_volume != null && nextVolume > Number(cell.max_volume)) {
    throw AppException.unprocessable('Destination cell volume capacity exceeded');
  }
}

async function markOccupied(sql: Sql, tenantId: string, cellId: string): Promise<void> {
  await sql.query(`UPDATE cells SET is_occupied = true WHERE id = $1 AND tenant_id = $2`, [
    cellId,
    tenantId,
  ]);
}

/**
 * Move a whole stock row into a cell without changing its total quantity, and record the TRANSFER.
 * Placing it again into the same cell changes nothing, so a repeated command adds no movement.
 */
export async function applyPlace(
  sql: Sql,
  input: {
    tenantId: string;
    warehouseId: string;
    inventoryItemId: string;
    cellId: string;
    performedBy: string;
    reference?: string | null;
  },
): Promise<{ quantity: number; cellId: string }> {
  await lockMoveRows(sql, { ...input, toCellId: input.cellId });
  const items = list<{
    id: string;
    quantity: number | string;
    reserved_quantity: number | string;
    product_id: string;
    cell_id: string | null;
  }>(
    await sql.query(
      `SELECT id, quantity, reserved_quantity, product_id, cell_id FROM inventory_items
       WHERE id = $1 AND tenant_id = $2 AND warehouse_id = $3 FOR UPDATE`,
      [input.inventoryItemId, input.tenantId, input.warehouseId],
    ),
  );
  const item = items[0];
  if (!item) throw AppException.notFound('InventoryItem', input.inventoryItemId);
  const quantity = Number(item.quantity);
  if (item.cell_id === input.cellId || quantity === 0) return { quantity, cellId: input.cellId };
  await assertCellAccepts(sql, {
    tenantId: input.tenantId,
    warehouseId: input.warehouseId,
    cellId: input.cellId,
    productId: item.product_id,
    quantity,
    exceptItemId: input.inventoryItemId,
  });
  // One balance row per product, lot, serial and expiry in a cell: join the row that is already there.
  const twins = list<{ id: string }>(
    await sql.query(
      `SELECT t.id FROM inventory_items t
       JOIN inventory_items s ON s.id = $1
       WHERE t.tenant_id = $2 AND t.warehouse_id = $3 AND t.cell_id = $4 AND t.id <> s.id
         AND t.product_id = s.product_id
         AND t.lot_number IS NOT DISTINCT FROM s.lot_number
         AND t.serial_number IS NOT DISTINCT FROM s.serial_number
         AND t.expiry_date IS NOT DISTINCT FROM s.expiry_date
       FOR UPDATE OF t`,
      [input.inventoryItemId, input.tenantId, input.warehouseId, input.cellId],
    ),
  );
  if (twins[0]) {
    // Reservations point at the row, so reserved units cannot silently change it.
    if (Number(item.reserved_quantity) > 0) {
      throw AppException.unprocessable('Reserved units cannot be merged into an occupied cell');
    }
    await sql.query(`UPDATE inventory_items SET quantity = 0 WHERE id = $1`, [item.id]);
    await sql.query(`UPDATE inventory_items SET quantity = quantity + $1 WHERE id = $2`, [
      quantity,
      twins[0].id,
    ]);
  } else {
    await sql.query(`UPDATE inventory_items SET cell_id = $1 WHERE id = $2 AND tenant_id = $3`, [
      input.cellId,
      input.inventoryItemId,
      input.tenantId,
    ]);
  }
  await markOccupied(sql, input.tenantId, input.cellId);
  if (item.cell_id) {
    await sql.query(
      `UPDATE cells c SET is_occupied = EXISTS (
         SELECT 1 FROM inventory_items i
         WHERE i.cell_id = c.id AND i.tenant_id = c.tenant_id AND i.quantity > 0
       ) WHERE c.id = $1 AND c.tenant_id = $2`,
      [item.cell_id, input.tenantId],
    );
  }
  await sql.query(
    `INSERT INTO inventory_movements (
       id, tenant_id, warehouse_id, product_id, inventory_item_id, from_cell_id, to_cell_id,
       type, status, quantity, reference, performed_by, completed_at, lot_number, serial_number, expiry_date
     )
     SELECT $1, tenant_id, warehouse_id, product_id, id, $3, $4,
            'TRANSFER', 'COMPLETED', $5, $6, $7, now(), lot_number, serial_number, expiry_date
     FROM inventory_items WHERE id = $2`,
    [
      randomUUID(),
      item.id,
      item.cell_id,
      input.cellId,
      quantity,
      input.reference ?? null,
      input.performedBy,
    ],
  );
  return { quantity, cellId: input.cellId };
}
