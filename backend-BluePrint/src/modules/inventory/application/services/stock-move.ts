import { randomUUID } from 'crypto';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { assertMoveShape, assertSerialQuantity } from './stock-identity';

export interface Sql {
  query(sql: string, params?: unknown[]): Promise<unknown[]>;
}

export interface StockMoveInput {
  tenantId: string;
  warehouseId: string;
  inventoryItemId: string;
  type: string;
  quantity: number;
  fromCellId?: string | null;
  toCellId?: string | null;
  performedBy: string;
  reference?: string | null;
  notes?: string | null;
  /** Id of the movement. A repeat with the same id returns the first movement and moves nothing. */
  commandId?: string | null;
  /** Put-away of part of a receipt that has no cell yet. */
  fromUnplaced?: boolean;
}

interface ItemRow {
  id: string;
  tenant_id: string;
  warehouse_id: string;
  product_id: string;
  cell_id: string | null;
  quantity: number;
  reserved_quantity: number;
  lot_number: string | null;
  serial_number: string | null;
  expiry_date: Date | string | null;
  cost_price: string | number | null;
}

interface CellRow {
  id: string;
  is_active: boolean;
  max_weight: string | null;
  max_volume: string | null;
}

export interface SavedMovement {
  id: string;
  tenantId: string;
  warehouseId: string;
  productId: string;
  inventoryItemId: string;
  fromCellId: string | null;
  toCellId: string | null;
  type: string;
  status: string;
  quantity: number;
  reference: string | null;
  notes: string | null;
  performedBy: string | null;
  completedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  lotNumber: string | null;
  serialNumber: string | null;
  expiryDate: Date | string | null;
}

const MOVEMENT_COLUMNS = `id, tenant_id, warehouse_id, product_id, inventory_item_id, from_cell_id, to_cell_id,
  type, status, quantity, reference, notes, performed_by, completed_at, created_at, updated_at,
  lot_number, serial_number, expiry_date`;

/**
 * Locks a stock row together with the row it would join in the destination cell, by id. Every stock command locks
 * rows first (by id) and cells after them: two workers moving goods towards each other must not wait in a circle.
 */
export async function lockMoveRows(
  sql: Sql,
  input: { tenantId: string; inventoryItemId: string; toCellId: string },
): Promise<void> {
  await sql.query(
    `SELECT id FROM inventory_items WHERE id IN (
       SELECT $1::uuid
       UNION ALL
       SELECT t.id FROM inventory_items s
       JOIN inventory_items t ON t.tenant_id = s.tenant_id AND t.warehouse_id = s.warehouse_id
         AND t.product_id = s.product_id AND t.cell_id = $3
         AND t.lot_number IS NOT DISTINCT FROM s.lot_number
         AND t.serial_number IS NOT DISTINCT FROM s.serial_number
         AND t.expiry_date IS NOT DISTINCT FROM s.expiry_date
       WHERE s.id = $1 AND s.tenant_id = $2)
     AND tenant_id = $2 ORDER BY id FOR UPDATE`,
    [input.inventoryItemId, input.tenantId, input.toCellId],
  );
}

/** Move stock inside an open transaction. */
export async function applyStockMove(sql: Sql, input: StockMoveInput): Promise<SavedMovement> {
  if (input.toCellId) await lockMoveRows(sql, { ...input, toCellId: input.toCellId });
  const source = await lockSource(sql, input.tenantId, input.inventoryItemId);
  if (input.commandId) {
    const done = await one<Record<string, unknown>>(
      sql,
      `SELECT ${MOVEMENT_COLUMNS} FROM inventory_movements WHERE id = $1 AND tenant_id = $2`,
      [input.commandId, input.tenantId],
    );
    if (
      done &&
      (done.inventory_item_id !== input.inventoryItemId ||
        Number(done.quantity) !== input.quantity ||
        (input.toCellId && done.to_cell_id !== input.toCellId))
    ) {
      throw AppException.conflict('Command id was already used for another movement');
    }
    if (done) return toMovement(done);
  }
  const fromCell = input.fromCellId ?? source.cell_id;
  const toCell = input.toCellId ?? null;
  const unplaced = input.fromUnplaced && !source.cell_id;
  assertMoveShape({
    type: unplaced ? 'INBOUND' : input.type,
    quantity: input.quantity,
    fromCellId: input.type === 'TRANSFER' ? fromCell : input.fromCellId,
    toCellId: toCell,
  });
  if (input.fromCellId && input.fromCellId !== source.cell_id) {
    throw AppException.unprocessable(
      'fromCellId does not match the current location of the inventory item',
    );
  }
  if (source.warehouse_id !== input.warehouseId) {
    throw AppException.unprocessable('Inventory item does not belong to the specified warehouse');
  }
  assertSerialQuantity(source.serial_number, input.quantity);

  const cellIds = [...new Set([fromCell, toCell].filter((id): id is string => !!id))].sort();
  const cells = await lockCells(sql, input.tenantId, input.warehouseId, cellIds);
  for (const cell of cells) {
    if (!cell.is_active) throw AppException.unprocessable('Cell is inactive');
  }

  const available = Number(source.quantity) - Number(source.reserved_quantity);
  if (available < input.quantity) {
    throw AppException.unprocessable(
      `Insufficient available stock. Requested: ${input.quantity}, Available: ${available}`,
    );
  }

  const product = await one<{ is_active: boolean; weight: string | null; volume: string | null }>(
    sql,
    `SELECT is_active, weight, volume FROM products WHERE id = $1 AND tenant_id = $2`,
    [source.product_id, input.tenantId],
  );
  if (!product?.is_active) throw AppException.unprocessable('Product is inactive');

  if (toCell) await assertCapacity(sql, input.tenantId, toCell, cells, product, input.quantity);

  if (source.serial_number) {
    await sql.query(
      `UPDATE inventory_items SET cell_id = $1, quantity = $2 WHERE id = $3 AND tenant_id = $4`,
      [toCell ?? source.cell_id, toCell ? 1 : 0, source.id, input.tenantId],
    );
  } else {
    await sql.query(
      `UPDATE inventory_items SET quantity = quantity - $1 WHERE id = $2 AND tenant_id = $3`,
      [input.quantity, source.id, input.tenantId],
    );
    if (toCell) await upsertDestination(sql, input, source, toCell);
  }

  await refreshOccupied(sql, input.tenantId, input.warehouseId, cellIds);
  return insertMovement(sql, input, source, fromCell, toCell);
}

async function lockSource(sql: Sql, tenantId: string, id: string): Promise<ItemRow> {
  const row = await one<ItemRow>(
    sql,
    `SELECT id, tenant_id, warehouse_id, product_id, cell_id, quantity, reserved_quantity,
            lot_number, serial_number, expiry_date, cost_price
     FROM inventory_items WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
    [id, tenantId],
  );
  if (!row) throw AppException.notFound('InventoryItem', id);
  return row;
}

async function lockCells(
  sql: Sql,
  tenantId: string,
  warehouseId: string,
  ids: string[],
): Promise<CellRow[]> {
  if (!ids.length) return [];
  const rows = (await sql.query(
    `SELECT id, is_active, max_weight, max_volume FROM cells
     WHERE tenant_id = $1 AND warehouse_id = $2 AND id = ANY($3::uuid[])
     ORDER BY id FOR NO KEY UPDATE`,
    [tenantId, warehouseId, ids],
  )) as CellRow[];
  if (rows.length !== ids.length) throw AppException.notFound('Cell');
  return rows;
}

async function assertCapacity(
  sql: Sql,
  tenantId: string,
  cellId: string,
  cells: CellRow[],
  product: { weight: string | null; volume: string | null },
  quantity: number,
): Promise<void> {
  const cell = cells.find((row) => row.id === cellId);
  if (!cell) return;
  const maxWeight = num(cell.max_weight);
  const maxVolume = num(cell.max_volume);
  if (maxWeight === null && maxVolume === null) return;
  const totals = await one<{ weight: string; volume: string }>(
    sql,
    `SELECT COALESCE(SUM(i.quantity * COALESCE(p.weight, 0)), 0) AS weight,
            COALESCE(SUM(i.quantity * COALESCE(p.volume, 0)), 0) AS volume
     FROM inventory_items i
     JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
     WHERE i.cell_id = $1 AND i.tenant_id = $2 AND i.quantity > 0`,
    [cellId, tenantId],
  );
  const nextWeight = Number(totals?.weight ?? 0) + quantity * (num(product.weight) ?? 0);
  const nextVolume = Number(totals?.volume ?? 0) + quantity * (num(product.volume) ?? 0);
  if (maxWeight !== null && nextWeight > maxWeight) {
    throw AppException.unprocessable('Destination cell weight capacity exceeded');
  }
  if (maxVolume !== null && nextVolume > maxVolume) {
    throw AppException.unprocessable('Destination cell volume capacity exceeded');
  }
}

async function upsertDestination(
  sql: Sql,
  input: StockMoveInput,
  source: ItemRow,
  toCell: string,
): Promise<void> {
  const existing = await one<{ id: string }>(
    sql,
    `SELECT id FROM inventory_items
     WHERE tenant_id = $1 AND warehouse_id = $2 AND product_id = $3
       AND cell_id IS NOT DISTINCT FROM $4
       AND lot_number IS NOT DISTINCT FROM $5
       AND serial_number IS NOT DISTINCT FROM $6
       AND expiry_date IS NOT DISTINCT FROM $7
       AND id <> $8
     ORDER BY id
     FOR UPDATE`,
    [
      input.tenantId,
      input.warehouseId,
      source.product_id,
      toCell,
      source.lot_number,
      source.serial_number,
      source.expiry_date,
      source.id,
    ],
  );
  if (existing) {
    await sql.query(`UPDATE inventory_items SET quantity = quantity + $1 WHERE id = $2`, [
      input.quantity,
      existing.id,
    ]);
    return;
  }
  await sql.query(
    `INSERT INTO inventory_items (
       id, tenant_id, warehouse_id, product_id, cell_id, quantity, reserved_quantity,
       lot_number, serial_number, expiry_date, cost_price
     ) VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,$9,$10)
     ON CONFLICT (
       tenant_id, warehouse_id, product_id,
       COALESCE(cell_id, '00000000-0000-0000-0000-000000000000'::uuid),
       COALESCE(lot_number, ''),
       COALESCE(serial_number, ''),
       COALESCE(expiry_date, DATE '0001-01-01')
     )
     DO UPDATE SET quantity = inventory_items.quantity + EXCLUDED.quantity`,
    [
      randomUUID(),
      input.tenantId,
      input.warehouseId,
      source.product_id,
      toCell,
      input.quantity,
      source.lot_number,
      source.serial_number,
      source.expiry_date,
      source.cost_price,
    ],
  );
}

async function refreshOccupied(
  sql: Sql,
  tenantId: string,
  warehouseId: string,
  cellIds: string[],
): Promise<void> {
  if (!cellIds.length) return;
  await sql.query(
    `UPDATE cells c SET is_occupied = EXISTS (
       SELECT 1 FROM inventory_items i
       WHERE i.cell_id = c.id AND i.tenant_id = c.tenant_id AND i.quantity > 0
     )
     WHERE c.tenant_id = $1 AND c.warehouse_id = $2 AND c.id = ANY($3::uuid[])`,
    [tenantId, warehouseId, cellIds],
  );
}

async function insertMovement(
  sql: Sql,
  input: StockMoveInput,
  source: ItemRow,
  fromCell: string | null,
  toCell: string | null,
): Promise<SavedMovement> {
  const row = await one<Record<string, unknown>>(
    sql,
    `INSERT INTO inventory_movements (
       id, tenant_id, warehouse_id, product_id, inventory_item_id, from_cell_id, to_cell_id,
       type, status, quantity, reference, notes, performed_by, completed_at,
       lot_number, serial_number, expiry_date
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::movement_type_enum,'COMPLETED',$9,$10,$11,$12,now(),$13,$14,$15)
     RETURNING ${MOVEMENT_COLUMNS}`,
    [
      input.commandId ?? randomUUID(),
      input.tenantId,
      input.warehouseId,
      source.product_id,
      source.id,
      fromCell,
      toCell,
      input.type,
      input.quantity,
      input.reference ?? null,
      input.notes ?? null,
      input.performedBy,
      source.lot_number,
      source.serial_number,
      source.expiry_date,
    ],
  );
  if (!row) throw AppException.unprocessable('Movement was not recorded');
  return toMovement(row);
}

function toMovement(row: Record<string, unknown>): SavedMovement {
  const now = new Date();
  return {
    id: String(row.id),
    tenantId: String(row.tenant_id),
    warehouseId: String(row.warehouse_id),
    productId: String(row.product_id),
    inventoryItemId: String(row.inventory_item_id),
    fromCellId: (row.from_cell_id as string | null) ?? null,
    toCellId: (row.to_cell_id as string | null) ?? null,
    type: String(row.type),
    status: String(row.status),
    quantity: Number(row.quantity),
    reference: (row.reference as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    performedBy: (row.performed_by as string | null) ?? null,
    completedAt: row.completed_at ? new Date(String(row.completed_at)) : now,
    createdAt: row.created_at ? new Date(String(row.created_at)) : now,
    updatedAt: row.updated_at ? new Date(String(row.updated_at)) : now,
    lotNumber: (row.lot_number as string | null) ?? null,
    serialNumber: (row.serial_number as string | null) ?? null,
    expiryDate: (row.expiry_date as Date | string | null) ?? null,
  };
}

async function one<T>(sql: Sql, text: string, params: unknown[]): Promise<T | null> {
  const rows = (await sql.query(text, params)) as T[];
  return rows[0] ?? null;
}

function num(value: string | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
