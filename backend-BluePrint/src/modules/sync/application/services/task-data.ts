import { createHash } from 'crypto';

/** One query per call: SyncService passes its data source, whose connections carry the tenant context. */
interface Db {
  query(text: string, params?: unknown[]): Promise<any[]>;
}

export interface TaskData {
  /** Of everything below. The terminal sends it back and gets no copy while nothing has changed. */
  hash: string;
  /** True when a limit cut a list: a code missing from the lists is then unknown, not wrong. */
  truncated: boolean;
  products: Array<{ id: string; sku: string; name: string; barcode: string | null }>;
  cells: Array<{
    id: string;
    warehouseId: string;
    code: string;
    barcode: string | null;
    zoneType: string;
  }>;
  stock: Array<{
    inventoryItemId: string;
    warehouseId: string;
    productId: string;
    cellId: string | null;
    cellCode: string | null;
    lotNumber: string | null;
    serialNumber: string | null;
    expiryDate: string | null;
    quantity: number;
    reservedQuantity: number;
  }>;
}

export const TASK_DATA_LIMITS = { tasks: 200, products: 1000, cells: 5000, stock: 1000 };

/** Open tasks of this worker in the warehouses open to them. $1 tenant, $2 user, $3 allowed warehouses. */
const MY_TASKS = `my AS (
  SELECT id, type::text AS type, warehouse_id, order_id, product_id, from_cell_id, to_cell_id,
         metadata->>'inventoryItemId' AS item_id
  FROM tasks
  WHERE tenant_id = $1 AND assigned_to = $2 AND status IN ('ASSIGNED','IN_PROGRESS')
    AND ($3::uuid[] IS NULL OR warehouse_id = ANY($3::uuid[]))
  ORDER BY priority DESC, id LIMIT ${TASK_DATA_LIMITS.tasks})`;

/** Rows of the task's product or cell, for a task that names no stock row. */
const BY_PLACE = `my.item_id IS NULL AND my.type <> 'RECEIVE' AND s.quantity > 0`;

/**
 * What a terminal needs to check a scan without a network, for the caller's open tasks only. It is a
 * hint for the screen: the server checks every pushed scan again, and a count against changed stock is
 * refused. Stock changes without touching the task row, so this is always the full current set.
 */
export async function loadTaskData(
  db: Db,
  user: { tenantId: string; userId: string; warehouseIds: string[] | null },
): Promise<TaskData> {
  const params = [user.tenantId, user.userId, user.warehouseIds];
  const [count] = await db.query(
    `SELECT count(*)::int AS n FROM tasks
     WHERE tenant_id = $1 AND assigned_to = $2 AND status IN ('ASSIGNED','IN_PROGRESS')
       AND ($3::uuid[] IS NULL OR warehouse_id = ANY($3::uuid[]))`,
    params,
  );
  if (!count?.n) return withHash({ truncated: false, products: [], cells: [], stock: [] });

  // The row the task names; otherwise the rows of its product and cell. A task with neither lists nothing.
  const stock: TaskData['stock'] = await db.query(
    `WITH ${MY_TASKS}
     SELECT i.id AS "inventoryItemId", i.warehouse_id AS "warehouseId", i.product_id AS "productId",
            i.cell_id AS "cellId", c.code AS "cellCode", i.lot_number AS "lotNumber",
            i.serial_number AS "serialNumber", i.expiry_date::text AS "expiryDate",
            i.quantity, i.reserved_quantity AS "reservedQuantity"
     FROM inventory_items i LEFT JOIN cells c ON c.id = i.cell_id AND c.tenant_id = i.tenant_id
     WHERE i.tenant_id = $1 AND i.id IN (
       SELECT s.id FROM my JOIN inventory_items s ON s.id = my.item_id::uuid AND s.warehouse_id = my.warehouse_id
       UNION
       SELECT s.id FROM my JOIN inventory_items s ON s.product_id = my.product_id AND s.warehouse_id = my.warehouse_id
       WHERE ${BY_PLACE} AND (my.from_cell_id IS NULL OR my.from_cell_id = s.cell_id)
         AND (my.type <> 'COUNT' OR my.from_cell_id IS NOT NULL OR my.to_cell_id IS NULL OR my.to_cell_id = s.cell_id)
       UNION
       SELECT s.id FROM my JOIN inventory_items s ON s.warehouse_id = my.warehouse_id
         AND s.cell_id = COALESCE(my.from_cell_id, CASE WHEN my.type = 'COUNT' THEN my.to_cell_id END)
       WHERE ${BY_PLACE} AND my.product_id IS NULL)
     ORDER BY i.id LIMIT ${TASK_DATA_LIMITS.stock + 1}`,
    params,
  );

  // A receipt or put-away without a fixed target may go to any active cell of the warehouse.
  const cells: TaskData['cells'] = await db.query(
    `WITH ${MY_TASKS}
     SELECT c.id, c.warehouse_id AS "warehouseId", c.code, c.barcode, z.type AS "zoneType"
     FROM cells c JOIN zones z ON z.id = c.zone_id AND z.tenant_id = c.tenant_id
     WHERE c.tenant_id = $1 AND c.is_active AND (
       c.id IN (SELECT from_cell_id FROM my UNION SELECT to_cell_id FROM my)
       OR c.id = ANY($4::uuid[])
       OR c.warehouse_id IN (SELECT warehouse_id FROM my WHERE type IN ('RECEIVE','PUT_AWAY') AND to_cell_id IS NULL))
     ORDER BY (c.id IN (SELECT from_cell_id FROM my UNION SELECT to_cell_id FROM my) OR c.id = ANY($4::uuid[])) DESC NULLS LAST,
              c.code, c.id
     LIMIT ${TASK_DATA_LIMITS.cells + 1}`,
    [...params, stock.map((row) => row.cellId).filter(Boolean)],
  );

  const products: TaskData['products'] = await db.query(
    `WITH ${MY_TASKS}
     SELECT p.id, p.sku, p.name, p.barcode FROM products p
     WHERE p.tenant_id = $1 AND (
       p.id IN (SELECT product_id FROM my) OR p.id = ANY($4::uuid[])
       OR p.id IN (SELECT oi.product_id FROM order_items oi JOIN my ON my.order_id = oi.order_id
                   WHERE oi.tenant_id = $1 AND my.type = 'RECEIVE' AND my.product_id IS NULL))
     ORDER BY p.sku, p.id LIMIT ${TASK_DATA_LIMITS.products + 1}`,
    [...params, [...new Set(stock.map((row) => row.productId))]],
  );

  return withHash({
    truncated:
      count.n > TASK_DATA_LIMITS.tasks ||
      stock.length > TASK_DATA_LIMITS.stock ||
      cells.length > TASK_DATA_LIMITS.cells ||
      products.length > TASK_DATA_LIMITS.products,
    products: products.slice(0, TASK_DATA_LIMITS.products),
    cells: cells.slice(0, TASK_DATA_LIMITS.cells),
    stock: stock.slice(0, TASK_DATA_LIMITS.stock),
  });
}

const withHash = (data: Omit<TaskData, 'hash'>): TaskData => ({
  hash: createHash('md5').update(JSON.stringify(data)).digest('hex'),
  ...data,
});
