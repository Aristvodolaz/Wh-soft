import { randomUUID } from 'crypto';
import { Sql } from './stock-move';

/**
 * Shared inbound primitive: adds units to the balance row for a warehouse, cell and product
 * (and lot, serial or expiry when given) and records one INBOUND movement. Used by commands that add stock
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
  lotNumber?: string | null;
  serialNumber?: string | null;
  expiryDate?: string | null;
}

export async function recordInbound(sql: Sql, input: InboundStockInput): Promise<string> {
  const identity = [input.lotNumber ?? null, input.serialNumber ?? null, input.expiryDate ?? null];
  const [item] = (await sql.query(
    `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity, reserved_quantity,
                                  lot_number, serial_number, expiry_date)
     VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,$9)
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
      input.productId,
      input.cellId,
      input.quantity,
      ...identity,
    ],
  )) as Array<{ id: string }>;
  // A concurrent change of the zone type waits for these goods: see ZoneRepository.changeTypeIfEmpty.
  await sql.query(`SELECT id FROM cells WHERE id = $1 AND tenant_id = $2 FOR NO KEY UPDATE`, [
    input.cellId,
    input.tenantId,
  ]);
  const movementId = randomUUID();
  await sql.query(
    `INSERT INTO inventory_movements (
       id, tenant_id, warehouse_id, product_id, inventory_item_id, to_cell_id,
       type, status, quantity, reference, notes, performed_by, completed_at,
       lot_number, serial_number, expiry_date
     ) VALUES ($1,$2,$3,$4,$5,$6,'INBOUND','COMPLETED',$7,$8,$9,$10,now(),$11,$12,$13)`,
    [
      movementId,
      input.tenantId,
      input.warehouseId,
      input.productId,
      item.id,
      input.cellId,
      input.quantity,
      input.reference,
      input.notes,
      input.performedBy,
      ...identity,
    ],
  );
  return movementId;
}
