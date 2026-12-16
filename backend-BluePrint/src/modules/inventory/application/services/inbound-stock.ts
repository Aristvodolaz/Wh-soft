import { randomUUID } from 'crypto';
import { Sql } from './stock-move';

/**
 * Shared inbound primitive: adds units to the balance row for a warehouse, cell and product
 * (no lot, serial or expiry) and records one INBOUND movement. Used by commands that add stock
 * without an inbound order (for example the MICRO opening balance and receive).
 * Callers own the transaction and the authorization checks.
 */
export interface InboundStockInput {
  tenantId: string;
  warehouseId: string;
  cellId: string;
  productId: string;
  quantity: number;
  performedBy: string;
  reference: string | null;
  notes: string | null;
}

export async function recordInbound(sql: Sql, input: InboundStockInput): Promise<string> {
  const [item] = (await sql.query(
    `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity, reserved_quantity)
     VALUES ($1,$2,$3,$4,$5,$6,0)
     ON CONFLICT (
       tenant_id, warehouse_id, product_id,
       COALESCE(cell_id, '00000000-0000-0000-0000-000000000000'::uuid),
       COALESCE(lot_number, ''), COALESCE(serial_number, ''), COALESCE(expiry_date, DATE '0001-01-01')
     ) DO UPDATE SET quantity = inventory_items.quantity + EXCLUDED.quantity
     RETURNING id`,
    [randomUUID(), input.tenantId, input.warehouseId, input.productId, input.cellId, input.quantity],
  )) as Array<{ id: string }>;
  await sql.query(`UPDATE cells SET is_occupied = true WHERE id = $1 AND tenant_id = $2`, [input.cellId, input.tenantId]);
  const movementId = randomUUID();
  await sql.query(
    `INSERT INTO inventory_movements (
       id, tenant_id, warehouse_id, product_id, inventory_item_id, to_cell_id,
       type, status, quantity, reference, notes, performed_by, completed_at
     ) VALUES ($1,$2,$3,$4,$5,$6,'INBOUND','COMPLETED',$7,$8,$9,$10,now())`,
    [movementId, input.tenantId, input.warehouseId, input.productId, item.id, input.cellId, input.quantity, input.reference, input.notes, input.performedBy],
  );
  return movementId;
}
