import { cellSize, CellSizeRow, productSize, sizeRefusal } from '../../domain/cell-fit';
import { Sql } from './stock-move';

/**
 * Why `quantity` more units do not go into the cell: size of a unit, then weight and volume together with what
 * already lies there. Null when they do, or when a limit or a measurement is missing.
 * A command that writes stock locks the cell first; the trigger `enforce_cell_capacity()` repeats the check.
 */
export async function cellRefusal(
  sql: Sql,
  input: {
    tenantId: string;
    cellId: string;
    productId: string;
    quantity: number;
    /** An item already counted in the cell that is being placed again. */
    exceptItemId?: string;
  },
): Promise<string | null> {
  const [row] = (await sql.query(
    `SELECT c.code, c.max_weight, c.max_volume, c.length_cm, c.width_cm, c.height_cm,
            p.weight, p.volume, p.attributes
     FROM cells c JOIN products p ON p.id = $3 AND p.tenant_id = c.tenant_id
     WHERE c.id = $1 AND c.tenant_id = $2`,
    [input.cellId, input.tenantId, input.productId],
  )) as Array<
    CellSizeRow & {
      code: string;
      max_weight: string | null;
      max_volume: string | null;
      weight: string | null;
      volume: string | null;
      attributes: Record<string, unknown> | null;
    }
  >;
  if (!row) return null;
  const size = sizeRefusal(productSize(row.attributes), cellSize(row), row.code);
  if (size || (row.max_weight === null && row.max_volume === null)) return size;
  const [load] = (await sql.query(
    `SELECT COALESCE(SUM(i.quantity * COALESCE(p.weight, 0)), 0) AS weight,
            COALESCE(SUM(i.quantity * COALESCE(p.volume, 0)), 0) AS volume
     FROM inventory_items i
     JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
     WHERE i.cell_id = $1 AND i.tenant_id = $2 AND i.id IS DISTINCT FROM $3::uuid AND i.quantity > 0`,
    [input.cellId, input.tenantId, input.exceptItemId ?? null],
  )) as Array<{ weight: string; volume: string }>;
  const over = (max: string | null, used: string, unit: string | null): boolean =>
    max !== null && Number(used) + input.quantity * Number(unit ?? 0) > Number(max);
  if (over(row.max_weight, load.weight, row.weight))
    return 'Destination cell weight capacity exceeded';
  if (over(row.max_volume, load.volume, row.volume))
    return 'Destination cell volume capacity exceeded';
  return null;
}
