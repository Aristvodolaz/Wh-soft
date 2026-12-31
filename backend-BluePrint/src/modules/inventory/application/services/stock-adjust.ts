import { AppException } from '../../../../shared/exceptions/app.exception';
import { Sql } from './stock-move';

export interface AdjustmentInput {
  expectedQuantity: number;
  actualQuantity?: number;
  delta?: number;
}

/** expectedQuantity is the version the caller read. actualQuantity or a signed delta sets the next count. */
export function nextAdjustmentQuantity(
  current: number,
  reserved: number,
  input: AdjustmentInput,
): number {
  const hasActual = input.actualQuantity !== undefined;
  const hasDelta = input.delta !== undefined;
  if (hasActual === hasDelta) {
    throw AppException.unprocessable('Provide either actualQuantity or delta');
  }
  if (!Number.isInteger(input.expectedQuantity) || input.expectedQuantity < 0) {
    throw AppException.unprocessable('expectedQuantity must be a non-negative integer');
  }
  if (current !== input.expectedQuantity) {
    throw AppException.conflict('Stock changed since it was read');
  }
  const next = hasActual ? input.actualQuantity! : current + input.delta!;
  if (!Number.isInteger(next)) {
    throw AppException.unprocessable('Adjustment result must be an integer');
  }
  if (next < 0) {
    throw AppException.unprocessable('Quantity cannot be negative');
  }
  if (next < reserved) {
    throw AppException.unprocessable('Quantity cannot fall below the reserved amount');
  }
  return next;
}

export interface StockAdjustmentCommand extends AdjustmentInput {
  tenantId: string;
  warehouseId: string;
  inventoryItemId: string;
  reason: string;
  performedBy: string;
}

export async function applyStockAdjustment(
  sql: Sql,
  input: StockAdjustmentCommand,
): Promise<{ before: number; after: number }> {
  if (!input.reason?.trim()) throw AppException.unprocessable('Adjustment reason is required');
  const rows = (await sql.query(
    `SELECT id, warehouse_id, cell_id, quantity, reserved_quantity, lot_number, serial_number, expiry_date, product_id
     FROM inventory_items WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
    [input.inventoryItemId, input.tenantId],
  )) as Array<Record<string, unknown>>;
  const row = rows[0];
  if (!row) throw AppException.notFound('InventoryItem', input.inventoryItemId);
  if (row.warehouse_id !== input.warehouseId) {
    throw AppException.unprocessable('Inventory item does not belong to the specified warehouse');
  }
  const before = Number(row.quantity);
  const after = nextAdjustmentQuantity(before, Number(row.reserved_quantity), input);
  // A serial item is one unit: refuse here, not as a CHECK error of the database, which the terminal repeats forever.
  if (row.serial_number && after > 1) {
    throw AppException.unprocessable('Серийный товар считается штуками: количество не больше 1');
  }
  if (after === before) return { before, after };
  // The counted goods already lie there, so the cell capacity trigger must not refuse the fact.
  await sql.query(`SELECT set_config('app.stock_count', 'on', true)`);
  await sql.query(`UPDATE inventory_items SET quantity = $1 WHERE id = $2 AND tenant_id = $3`, [
    after,
    row.id,
    input.tenantId,
  ]);
  await sql.query(`SELECT set_config('app.stock_count', '', true)`);
  if (row.cell_id) {
    await sql.query(
      `UPDATE cells c SET is_occupied = EXISTS (
         SELECT 1 FROM inventory_items i
         WHERE i.cell_id = c.id AND i.tenant_id = c.tenant_id AND i.quantity > 0
       ) WHERE c.id = $1 AND c.tenant_id = $2 AND c.warehouse_id = $3`,
      [row.cell_id, input.tenantId, input.warehouseId],
    );
  }
  await sql.query(
    `INSERT INTO inventory_movements (
       id, tenant_id, warehouse_id, product_id, inventory_item_id, from_cell_id, to_cell_id,
       type, status, quantity, notes, performed_by, completed_at, lot_number, serial_number, expiry_date
     ) VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$5,'ADJUSTMENT','COMPLETED',$6,$7,$8,now(),$9,$10,$11)`,
    [
      input.tenantId,
      input.warehouseId,
      row.product_id,
      row.id,
      row.cell_id,
      Math.abs(after - before),
      `before=${before};after=${after};reason=${input.reason.trim()}`,
      input.performedBy,
      row.lot_number,
      row.serial_number,
      row.expiry_date,
    ],
  );
  return { before, after };
}
