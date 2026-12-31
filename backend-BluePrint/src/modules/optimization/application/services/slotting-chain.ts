import { ruMessage } from '../../../../shared/exceptions/ru-message';
import { cellRefusal } from '../../../inventory/application/services/cell-capacity';
import { Sql } from '../../../inventory/application/services/stock-move';

/** One relocation of everything a product has in a cell. A swap goes through a free buffer cell. */
export interface SlottingStep {
  productId: string;
  fromCellId: string;
  toCellId: string;
  /** Travel saved by the whole relocation; 0 on the way to a buffer. */
  savedTravelM: number;
  /** Pick lines in the window of the plan; compared with the fact later. */
  picks?: number;
}

export interface SlottingChain {
  tenantId: string;
  warehouseId: string;
  planId: string;
  steps: SlottingStep[];
}

const OPEN = `('PENDING','ASSIGNED','IN_PROGRESS')`;

/** Replenishment and slotting of one warehouse are planned one at a time. Held until the transaction ends. */
export async function lockWarehousePlans(sql: Sql, warehouseId: string): Promise<void> {
  await sql.query(`SELECT pg_advisory_xact_lock(hashtextextended('inventum.plans:' || $1, 0))`, [
    warehouseId,
  ]);
}

/** Relocations still to be done: the open task of each chain and the steps waiting behind it. */
export async function openSlottingSteps(
  sql: Sql,
  tenantId: string,
  warehouseId: string,
): Promise<Array<SlottingStep & { planId: string | null; waiting: boolean }>> {
  return (await sql.query(
    `SELECT s.step->>'productId' AS "productId", s.step->>'fromCellId' AS "fromCellId",
            s.step->>'toCellId' AS "toCellId", COALESCE((s.step->>'savedTravelM')::float8, 0) AS "savedTravelM",
            t.metadata->'slotting'->>'planId' AS "planId", s.n > 1 AS waiting
     FROM tasks t
     CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(t.metadata->'slotting'->'steps') = 'array'
       THEN t.metadata->'slotting'->'steps' ELSE jsonb_build_array(jsonb_build_object(
         'productId', t.product_id, 'fromCellId', t.from_cell_id, 'toCellId', t.to_cell_id,
         'savedTravelM', t.metadata->'savedTravelM')) END) WITH ORDINALITY AS s(step, n)
     WHERE t.tenant_id = $1 AND t.warehouse_id = $2 AND t.type = 'TRANSFER' AND t.status IN ${OPEN}
       AND t.metadata->>'source' = 'dynamic-slotting' AND t.product_id IS NOT NULL
     ORDER BY t.created_at, t.id, s.n`,
    [tenantId, warehouseId],
  )) as Array<SlottingStep & { planId: string | null; waiting: boolean }>;
}

/**
 * Creates the task for the first step that still has goods to move, one stock row (lot) at a time.
 * The next task appears only when the previous one has posted its movement, so a target cell is always
 * empty before the goods are sent there, and a stop at any step leaves every unit in a real cell.
 * Returns the reason when the chain cannot go on; null when a task was created or nothing is left.
 */
export async function createNextStep(sql: Sql, chain: SlottingChain): Promise<string | null> {
  for (const [index, step] of chain.steps.entries()) {
    const rows = (await sql.query(
      `SELECT quantity, reserved_quantity, lot_number, expiry_date::text AS expiry_date FROM inventory_items
       WHERE tenant_id = $1 AND warehouse_id = $2 AND product_id = $3 AND cell_id = $4 AND quantity > 0
       ORDER BY expiry_date NULLS LAST, created_at, id`,
      [chain.tenantId, chain.warehouseId, step.productId, step.fromCellId],
    )) as Array<{
      quantity: number;
      reserved_quantity: number;
      lot_number: string | null;
      expiry_date: string | null;
    }>;
    if (rows.length === 0) continue;
    if (rows.some((row) => Number(row.reserved_quantity) > 0)) {
      return 'Следующее перемещение не создано: товар зарезервирован под заказ.';
    }
    const [target] = (await sql.query(
      `SELECT c.is_active AND z.is_active AS active, EXISTS (
                SELECT 1 FROM inventory_items i
                WHERE i.tenant_id = c.tenant_id AND i.cell_id = c.id AND i.quantity > 0 AND i.product_id <> $3) AS taken
       FROM cells c JOIN zones z ON z.id = c.zone_id WHERE c.id = $2 AND c.tenant_id = $1`,
      [chain.tenantId, step.toCellId, step.productId],
    )) as Array<{ active: boolean; taken: boolean }>;
    if (!target?.active) return 'Следующее перемещение не создано: ячейка отключена.';
    if (target.taken) return 'Следующее перемещение не создано: ячейка занята другим товаром.';

    const refusal = await cellRefusal(sql, {
      tenantId: chain.tenantId,
      cellId: step.toCellId,
      productId: step.productId,
      quantity: rows.reduce((sum, row) => sum + Number(row.quantity), 0),
    });
    if (refusal) return `Следующее перемещение не создано. ${ruMessage(refusal)}.`;

    const rest = chain.steps.slice(index);
    await sql.query(
      `INSERT INTO tasks (tenant_id, warehouse_id, type, priority, title, description, product_id, quantity,
                          from_cell_id, to_cell_id, metadata)
       SELECT p.tenant_id, $2, 'TRANSFER', 'LOW', left('Переместить ' || p.sku || ': ' || f.code || ' → ' || t.code, 255),
              $6, p.id, $7, f.id, t.id,
              jsonb_strip_nulls($8::jsonb || jsonb_build_object('sku', p.sku, 'barcode', COALESCE(p.barcode, p.sku),
                'fromCellCode', f.code, 'toCellCode', t.code))
       FROM products p, cells f, cells t
       WHERE p.id = $3 AND f.id = $4 AND t.id = $5 AND p.tenant_id = $1 AND f.tenant_id = $1 AND t.tenant_id = $1`,
      [
        chain.tenantId,
        chain.warehouseId,
        step.productId,
        step.fromCellId,
        step.toCellId,
        'Динамическое размещение: товар переезжает в более удобную ячейку.' +
          (rest.length > 1
            ? ` После этого перемещения появятся следующие, всего ещё: ${rest.length - 1}.`
            : ''),
        rows[0].quantity,
        JSON.stringify({
          source: 'dynamic-slotting',
          // An object, so the terminal does not list it among the details for the worker.
          slotting: { planId: chain.planId, steps: rest },
          // Counted once, on the last lot of the relocation.
          savedTravelM: rows.length === 1 ? step.savedTravelM : 0,
          lotNumber: rows[0].lot_number,
          expiryDate: rows[0].expiry_date,
        }),
      ],
    );
    return null;
  }
  return null;
}

/** Runs in the transaction that completed a slotting task: a repeat posts nothing, so it adds no task either. */
export async function continueSlotting(
  sql: Sql,
  input: { tenantId: string; taskId: string },
): Promise<void> {
  const [task] = (await sql.query(
    `SELECT warehouse_id AS "warehouseId", metadata->'slotting'->>'planId' AS "planId",
            metadata->'slotting'->'steps' AS steps
     FROM tasks WHERE id = $2 AND tenant_id = $1 AND type = 'TRANSFER'
       AND metadata->>'source' = 'dynamic-slotting' AND jsonb_typeof(metadata->'slotting'->'steps') = 'array'`,
    [input.tenantId, input.taskId],
  )) as Array<Omit<SlottingChain, 'tenantId'>>;
  if (!task) return;
  // Part of the goods is still in the old cell: the saving is counted by the task that takes the last of them.
  await sql.query(
    `UPDATE tasks t SET metadata = t.metadata || '{"savedTravelM": 0}'
     WHERE t.id = $2 AND t.tenant_id = $1 AND EXISTS (
       SELECT 1 FROM inventory_items i WHERE i.tenant_id = $1 AND i.product_id = t.product_id
         AND i.cell_id = t.from_cell_id AND i.quantity > 0)`,
    [input.tenantId, input.taskId],
  );
  const stopped = await createNextStep(sql, { ...task, tenantId: input.tenantId });
  if (stopped) {
    await sql.query(
      `UPDATE tasks SET description = concat_ws(' ', description, $3::text) WHERE id = $2 AND tenant_id = $1`,
      [input.tenantId, input.taskId, stopped],
    );
  }
}
