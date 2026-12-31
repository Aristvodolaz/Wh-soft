import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { Sql } from '../../../inventory/application/services/stock-move';
import { cellSize, productSize } from '../../../inventory/domain/cell-fit';
import { classifyAbcXyz, weeklyUnits, WINDOW_DAYS } from '../../domain/slotting/abc-xyz';
import {
  PlacementCheck,
  SlotCell,
  SlotSku,
  SlottingMove,
  SlottingPlan,
  canPlanInto,
  cellLevel,
  planSlotting,
  validatePlacement,
} from '../../domain/slotting/slotting-engine';
import {
  ChainPlan,
  assertApply,
  buildChains,
  confirmPlan,
  planFingerprint,
} from './slotting-command';
import { DEFAULT_SLOTTING, rulesOf, SlottingSettings, thresholdsOf } from './slotting-settings';
import { createNextStep, lockWarehousePlans, openSlottingSteps } from './slotting-chain';
import { rowsOf } from '../../../../shared/database/rows-of';
import { ApplySlottingDto, SlottingQueryDto } from '../dto/optimization.dto';
import { LOCAL_TODAY, localDay } from '../../../../shared/database/local-day';

function definedOnly<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const sqlOf = (db: DataSource | EntityManager): Sql => ({
  query: async (text, params) => rowsOf(await db.query(text, params)),
});

interface StockRow {
  product_id: string;
  cell_id: string;
  quantity: string;
  reserved: string;
  sku: string;
  weight: string | null;
  volume: string | null;
  is_active: boolean;
  attributes: Record<string, unknown>;
}

type OpenStep = Awaited<ReturnType<typeof openSlottingSteps>>[number];
type SizedMove = SlottingMove & { quantity: number };

interface Context {
  settings: SlottingSettings;
  skus: SlotSku[];
  cells: SlotCell[];
  /** Empty storage cells that no open task uses. */
  freeCells: SlotCell[];
  codes: Map<string, string>;
  /** Units in the product's main cell: all of them move. */
  quantityByProduct: Map<string, number>;
  /** Unfinished relocations of earlier plans. */
  open: OpenStep[];
  /** Storage cells without an aisle or a bay: the model cannot tell how far they are. */
  unaddressedCells: number;
}

export interface SlottingMoveView extends SlottingMove {
  quantity: number;
  /** Already being done by an earlier plan. */
  openTask: boolean;
  /** Part of an earlier plan, waits until its cell is free. */
  queued: boolean;
  /** Buffer cell of a swap. */
  viaCode: string | null;
  /** Why confirming the plan does not include this move; null when it does. */
  manualReason: string | null;
}

/** The plan plus what apply would do with it: `planId` confirms exactly these `applicable` moves. */
export type SlottingPlanView = Omit<SlottingPlan, 'moves'> & {
  planId: string;
  applicable: number;
  unaddressedCells: number;
  moves: SlottingMoveView[];
};

/** Relocations finished within the window: what the plan promised for the days since then, and what came out. */
export interface SlottingEffect {
  relocations: number;
  windowDays: number;
  /** Metres. Distances are of the model in both; the fact is the number of picks from the new cell. */
  forecastM: number;
  actualM: number;
  forecastPicks: number;
  actualPicks: number;
}

/**
 * Pick lines and units per week of the window: 90 whole days of the organization, today is not over and does not
 * count. Week 0 ends yesterday. $1 tenant, $2 warehouse; `today` is a date expression.
 */
export function demandSql(today = LOCAL_TODAY): string {
  const day = localDay('COALESCE(completed_at, created_at)');
  return `
    SELECT product_id, (${today} - 1 - ${day}) / 7 AS week, COUNT(*) AS picks, SUM(quantity) AS units
    FROM inventory_movements
    WHERE tenant_id = $1 AND warehouse_id = $2 AND type = 'OUTBOUND' AND status = 'COMPLETED'
      AND ${day} >= ${today} - ${WINDOW_DAYS} AND ${day} < ${today}
    GROUP BY product_id, 2`;
}

const hasAddress = (c: { aisle?: string | null; bay?: string | null }) => !!c.aisle && !!c.bay;
const DEFAULT_LIMIT = 20;

/** The chains with the biggest total saving, up to `limit` products. A longer chain is taken alone, never cut. */
function selectChains(plan: SlottingPlan, ctx: Context, limit = DEFAULT_LIMIT) {
  const moves: SizedMove[] = plan.moves.map((m) => ({
    ...m,
    quantity: ctx.quantityByProduct.get(m.productId) ?? 0,
  }));
  const targets = new Set(moves.map((m) => m.toCellId));
  const buffers = ctx.freeCells.filter((c) => !targets.has(c.cellId));
  const skus = new Map(ctx.skus.map((s) => [s.productId, s]));
  const chains = buildChains(moves, (move) => {
    const sku = skus.get(move.productId)!;
    const at = buffers.findIndex((c) =>
      canPlanInto(validatePlacement(sku, c, move.abc, 1, rulesOf(ctx.settings))),
    );
    return at < 0 ? null : buffers.splice(at, 1)[0].cellId;
  });

  const reasons = new Map<string, string>();
  const chosen: ChainPlan<SizedMove>[] = [];
  // A product that waits in a buffer has two steps but one gain.
  const gain = (c: ChainPlan<SizedMove>) =>
    [...new Map(c.steps.map((m) => [m.productId, m.gainM])).values()].reduce(
      (sum, m) => sum + m,
      0,
    );
  const products = (c: ChainPlan<SizedMove>) => new Set(c.steps.map((m) => m.productId));
  let count = 0;
  for (const chain of chains.sort((a, b) => gain(b) - gain(a))) {
    const ids = products(chain);
    let reason = '';
    if (chain.blocked)
      reason = 'Товары меняются местами, а свободной подходящей ячейки для обмена нет';
    else if (gain(chain) <= 0) reason = 'Перемещение не даёт выигрыша';
    else if (count > 0 && count + ids.size > limit) reason = 'Войдёт в следующий план';
    if (reason) {
      for (const id of ids) reasons.set(id, reason);
      continue;
    }
    chosen.push(chain);
    count += ids.size;
  }
  return { moves, chosen, reasons, count };
}

@Injectable()
export class SlottingService {
  constructor(private readonly dataSource: DataSource) {}

  async settings(tenantId: string, warehouseId: string): Promise<SlottingSettings> {
    return this.readSettings(sqlOf(this.dataSource), tenantId, warehouseId);
  }

  private async readSettings(
    sql: Sql,
    tenantId: string,
    warehouseId: string,
  ): Promise<SlottingSettings> {
    const [row] = (await sql.query(
      `SELECT abc_a_pct AS "abcAPct", abc_b_pct AS "abcBPct", xyz_x_pct AS "xyzXPct", xyz_y_pct AS "xyzYPct",
              heavy_kg::float8 AS "heavyKg", max_heavy_level AS "maxHeavyLevel",
              golden_from AS "goldenFrom", golden_to AS "goldenTo"
       FROM slotting_settings WHERE tenant_id = $1 AND warehouse_id = $2`,
      [tenantId, warehouseId],
    )) as SlottingSettings[];
    return row ?? DEFAULT_SLOTTING;
  }

  async saveSettings(
    tenantId: string,
    warehouseId: string,
    s: SlottingSettings,
  ): Promise<SlottingSettings> {
    if (s.abcAPct >= s.abcBPct)
      throw AppException.unprocessable('Порог класса A должен быть меньше порога класса B');
    if (s.xyzXPct >= s.xyzYPct)
      throw AppException.unprocessable('Порог класса X должен быть меньше порога класса Y');
    if (s.goldenFrom > s.goldenTo)
      throw AppException.unprocessable('Нижний ярус золотой зоны должен быть не выше верхнего');
    const saved = await sqlOf(this.dataSource).query(
      `INSERT INTO slotting_settings (tenant_id, warehouse_id, abc_a_pct, abc_b_pct, xyz_x_pct, xyz_y_pct,
                                      heavy_kg, max_heavy_level, golden_from, golden_to)
       SELECT tenant_id, id, $3, $4, $5, $6, $7, $8, $9, $10 FROM warehouses WHERE tenant_id = $1 AND id = $2
       ON CONFLICT (tenant_id, warehouse_id) DO UPDATE SET abc_a_pct = EXCLUDED.abc_a_pct,
         abc_b_pct = EXCLUDED.abc_b_pct, xyz_x_pct = EXCLUDED.xyz_x_pct, xyz_y_pct = EXCLUDED.xyz_y_pct,
         heavy_kg = EXCLUDED.heavy_kg, max_heavy_level = EXCLUDED.max_heavy_level,
         golden_from = EXCLUDED.golden_from, golden_to = EXCLUDED.golden_to, updated_at = now()
       RETURNING warehouse_id`,
      [
        tenantId,
        warehouseId,
        s.abcAPct,
        s.abcBPct,
        s.xyzXPct,
        s.xyzYPct,
        s.heavyKg,
        s.maxHeavyLevel,
        s.goldenFrom,
        s.goldenTo,
      ],
    );
    if (!saved.length) throw AppException.notFound('Warehouse', warehouseId, 'Склад не найден');
    return this.settings(tenantId, warehouseId);
  }

  /** Forecast and fact of finished relocations. A relocation counts until the product is moved again. */
  async effect(tenantId: string, warehouseId: string): Promise<SlottingEffect> {
    const [row] = (await sqlOf(this.dataSource).query(
      `WITH moved AS (
         SELECT product_id, to_cell_id, completed_at,
                (metadata->>'savedTravelM')::float8 AS saved,
                (metadata->'slotting'->'steps'->0->>'picks')::float8 AS picks,
                LEAD(completed_at, 1, now()) OVER (PARTITION BY product_id ORDER BY completed_at, id) AS until
         FROM tasks
         WHERE tenant_id = $1 AND warehouse_id = $2 AND type = 'TRANSFER' AND status = 'COMPLETED'
           AND metadata->>'source' = 'dynamic-slotting' AND completed_at >= now() - make_interval(days => ${WINDOW_DAYS})
       ), compared AS (
         SELECT saved / picks AS per_pick, picks * EXTRACT(EPOCH FROM until - completed_at) / 86400 / ${WINDOW_DAYS} AS forecast,
                (SELECT count(*) FROM inventory_movements m
                 WHERE m.tenant_id = $1 AND m.warehouse_id = $2 AND m.type = 'OUTBOUND' AND m.status = 'COMPLETED'
                   AND m.product_id = moved.product_id AND m.from_cell_id = moved.to_cell_id
                   AND m.completed_at > moved.completed_at AND m.completed_at <= moved.until) AS actual
         FROM moved WHERE picks > 0 AND saved <> 0
       )
       SELECT count(*)::int AS relocations, COALESCE(SUM(per_pick * forecast), 0)::float8 AS "forecastM",
              COALESCE(SUM(per_pick * actual), 0)::float8 AS "actualM",
              COALESCE(SUM(forecast), 0)::float8 AS "forecastPicks", COALESCE(SUM(actual), 0)::int AS "actualPicks"
       FROM compared`,
      [tenantId, warehouseId],
    )) as Array<Omit<SlottingEffect, 'windowDays'>>;
    return {
      ...row,
      windowDays: WINDOW_DAYS,
      forecastM: Math.round(row.forecastM),
      actualM: Math.round(row.actualM),
      forecastPicks: Math.round(row.forecastPicks),
    };
  }

  /** ABC/XYZ matrix + travel-minimising relocation plan (dry run). */
  async plan(
    tenantId: string,
    warehouseId: string,
    q: SlottingQueryDto = {},
  ): Promise<SlottingPlanView> {
    const { ctx, plan } = await this.compute(sqlOf(this.dataSource), tenantId, warehouseId, q);
    const { moves, chosen, reasons, count } = selectChains(plan, ctx);
    const buffers = new Map(chosen.flatMap((c) => [...c.buffers]));
    return {
      ...plan,
      planId: planFingerprint(chosen.flatMap((c) => c.steps)),
      applicable: count,
      unaddressedCells: ctx.unaddressedCells,
      moves: [
        ...moves.map((m) => ({
          ...m,
          openTask: false,
          queued: false,
          viaCode: ctx.codes.get(buffers.get(m.productId) ?? '') ?? null,
          manualReason: reasons.get(m.productId) ?? null,
        })),
        ...this.openMoves(plan, ctx),
      ],
    };
  }

  /** One line per product that an earlier plan is still moving. */
  private openMoves(plan: SlottingPlan, ctx: Context): SlottingMoveView[] {
    const byProduct = new Map<string, OpenStep[]>();
    for (const step of ctx.open) {
      byProduct.set(step.productId, [...(byProduct.get(step.productId) ?? []), step]);
    }
    return [...byProduct].map(([productId, steps]) => {
      const last = steps[steps.length - 1];
      const known = plan.classified.find((c) => c.productId === productId);
      return {
        productId,
        sku: ctx.skus.find((s) => s.productId === productId)?.sku ?? '',
        abc: known?.abc ?? 'C',
        xyz: known?.xyz ?? 'Z',
        fromCellId: steps[0].fromCellId,
        toCellId: last.toCellId,
        fromCode: ctx.codes.get(steps[0].fromCellId) ?? '',
        toCode: ctx.codes.get(last.toCellId) ?? '',
        picks: known?.picks ?? 0,
        savedTravelM: steps.reduce((sum, s) => sum + s.savedTravelM, 0),
        gainM: 0,
        reason: 'Уже перемещается по прежнему плану',
        warnings: [],
        quantity: ctx.quantityByProduct.get(productId) ?? 0,
        openTask: true,
        queued: steps.every((s) => s.waiting),
        viaCode: steps.length > 1 ? (ctx.codes.get(steps[0].toCellId) ?? null) : null,
        manualReason: null,
      };
    });
  }

  private async compute(
    sql: Sql,
    tenantId: string,
    warehouseId: string,
    q: SlottingQueryDto,
  ): Promise<{ ctx: Context; plan: SlottingPlan }> {
    const started = Date.now();
    const ctx = await this.loadContext(sql, tenantId, warehouseId);
    const plan = planSlotting({
      skus: ctx.skus,
      // Without an address a cell would look like the nearest one.
      cells: ctx.cells.filter(hasAddress),
      minSavingsM: q.minSavingsM,
      elapsedMs: Date.now() - started,
      rules: rulesOf(ctx.settings),
      thresholds: thresholdsOf(ctx.settings),
      layout: definedOnly({ aisleSpacing: q.aisleSpacing, bayLength: q.bayLength }),
    });
    return { ctx, plan };
  }

  /** Two-level validation of a manual product → cell assignment. */
  async validate(
    tenantId: string,
    warehouseId: string,
    productId: string,
    cellId: string,
  ): Promise<PlacementCheck & { allowed: boolean; abc: string; xyz: string }> {
    const ctx = await this.loadContext(sqlOf(this.dataSource), tenantId, warehouseId);
    const sku = ctx.skus.find((s) => s.productId === productId);
    if (!sku) throw AppException.notFound('Product stock', productId);
    const cell = ctx.cells.find((c) => c.cellId === cellId);
    if (!cell) throw AppException.notFound('Eligible storage cell', cellId);

    const { items } = classifyAbcXyz(ctx.skus, thresholdsOf(ctx.settings));
    const cls = items.find((i) => i.item.productId === productId)!;
    const maxLevel = ctx.cells.reduce((m, c) => Math.max(m, cellLevel(c)), 1);
    const check = validatePlacement(sku, cell, cls.abc, maxLevel, rulesOf(ctx.settings));
    return { ...check, allowed: check.hard.length === 0, abc: cls.abc, xyz: cls.xyz };
  }

  /**
   * Turns the best relocations into TRANSFER tasks. Each chain starts with one task; the next one is
   * created by the completion of the previous one (slotting-chain.ts).
   */
  async apply(
    tenantId: string,
    warehouseId: string,
    dto: ApplySlottingDto,
  ): Promise<{
    created: number;
    planId: string;
    plan: Pick<SlottingPlan, 'baselineTravelM' | 'proposedTravelM' | 'reductionPct'>;
  }> {
    return this.dataSource.transaction(async (manager) => {
      const sql = sqlOf(manager);
      await lockWarehousePlans(sql, warehouseId);
      const { ctx, plan } = await this.compute(sql, tenantId, warehouseId, dto);
      const { chosen } = selectChains(plan, ctx, dto.limit);
      // While its tasks are open, the same confirmation (double click, retry) is a repeat, not a new plan.
      const repeated = !!dto.planId && ctx.open.some((step) => step.planId === dto.planId);
      const decision = confirmPlan({
        moves: chosen.flatMap((c) => c.steps),
        confirm: dto.dryRun !== true && !plan.stopped,
        requestedPlanId: repeated ? null : dto.planId,
        alreadyApplied: repeated,
      });
      assertApply(decision);
      const result = {
        created: 0,
        planId: repeated ? dto.planId! : decision.planId,
        plan: {
          baselineTravelM: plan.baselineTravelM,
          proposedTravelM: plan.proposedTravelM,
          reductionPct: plan.reductionPct,
        },
      };
      if (decision.action !== 'apply' || chosen.length === 0) return result;

      await sql.query(
        `INSERT INTO slotting_applications (plan_id, tenant_id, warehouse_id) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id, warehouse_id, plan_id) DO UPDATE SET applied_at = now()`,
        [decision.planId, tenantId, warehouseId],
      );
      for (const chain of chosen) {
        const steps = chain.steps.map(
          ({ productId, fromCellId, toCellId, savedTravelM, picks }) => ({
            productId,
            fromCellId,
            toCellId,
            savedTravelM,
            picks,
          }),
        );
        const refused = await createNextStep(sql, {
          tenantId,
          warehouseId,
          planId: decision.planId,
          steps,
        });
        if (refused) throw AppException.conflict('Slotting plan is stale');
      }
      return { ...result, created: chosen.length };
    });
  }

  // ── Data ──────────────────────────────────────────────────────────────────────

  private async loadContext(sql: Sql, tenantId: string, warehouseId: string): Promise<Context> {
    const settings = await this.readSettings(sql, tenantId, warehouseId);
    const cellRows: Array<Record<string, string | null>> = (await sql.query(
      `
      SELECT c.id, c.code, c.aisle, c.bay, c.level, c.max_weight, c.max_volume, c.length_cm, c.width_cm, c.height_cm
      FROM cells c JOIN zones z ON z.id = c.zone_id
      WHERE c.tenant_id = $1 AND c.warehouse_id = $2
        AND c.is_active = true AND z.is_active = true AND z.type = 'STORAGE'
      ORDER BY c.code, c.id
      `,
      [tenantId, warehouseId],
    )) as Array<Record<string, string | null>>;

    // Stock per (product, cell), all lots together, with unit weight / volume
    const stockRows = (await sql.query(
      `
      SELECT ii.product_id, ii.cell_id, SUM(ii.quantity) AS quantity, SUM(ii.reserved_quantity) AS reserved,
             p.sku, p.weight, p.volume, p.is_active, p.attributes
      FROM inventory_items ii JOIN products p ON p.id = ii.product_id
      WHERE ii.tenant_id = $1 AND ii.warehouse_id = $2 AND ii.quantity > 0 AND ii.cell_id IS NOT NULL
      GROUP BY ii.product_id, ii.cell_id, p.id
      ORDER BY ii.product_id, ii.cell_id
      `,
      [tenantId, warehouseId],
    )) as StockRow[];

    const demandRows = (await sql.query(demandSql(), [tenantId, warehouseId])) as Array<{
      product_id: string;
      week: number;
      picks: string;
      units: string;
    }>;
    const demand = new Map<string, Array<{ week: number; picks: number; units: number }>>();
    for (const { product_id, week, picks, units } of demandRows) {
      const weeks = demand.get(product_id) ?? [];
      weeks.push({ week, picks: Number(picks), units: Number(units) });
      demand.set(product_id, weeks);
    }

    // Primary pick cell = the cell holding most units of the product; other cells stay fixed.
    const best = new Map<string, StockRow>();
    const quantityByProduct = new Map<string, number>();
    const productsIn = new Map<string, number>();
    for (const r of stockRows) {
      const pid = r.product_id;
      const cur = best.get(pid);
      if (!cur || Number(r.quantity) > Number(cur.quantity)) best.set(pid, r);
      productsIn.set(r.cell_id, (productsIn.get(r.cell_id) ?? 0) + 1);
    }

    const open = await openSlottingSteps(sql, tenantId, warehouseId);
    const moving = new Set(open.map((step) => step.productId));
    const taskCells = (await sql.query(
      `SELECT DISTINCT unnest(ARRAY[from_cell_id, to_cell_id]) AS id FROM tasks
       WHERE tenant_id = $1 AND warehouse_id = $2 AND status IN ('PENDING', 'ASSIGNED', 'IN_PROGRESS')`,
      [tenantId, warehouseId],
    )) as Array<{ id: string | null }>;
    const busy = new Set([
      ...taskCells.map((r) => r.id),
      ...open.flatMap((step) => [step.fromCellId, step.toCellId]),
    ]);
    const unaddressed = new Set(cellRows.filter((c) => !hasAddress(c)).map((c) => c.id));
    const fixedReason = (pid: string, row: StockRow): string | undefined => {
      if (moving.has(pid)) return 'Уже перемещается';
      // The server refuses to move such goods.
      if (!row.is_active) return 'Товар отключён в каталоге';
      if (Number(row.reserved) > 0) return 'Зарезервирован под заказ';
      if (productsIn.get(row.cell_id)! > 1) return 'В ячейке несколько товаров';
      if (busy.has(row.cell_id)) return 'По ячейке есть открытое задание';
      if (unaddressed.has(row.cell_id)) return 'У ячейки не указаны ряд и стеллаж';
      return undefined;
    };

    const skus: SlotSku[] = [];
    for (const [pid, r] of best) {
      const qty = Number(r.quantity);
      quantityByProduct.set(pid, qty);
      const unitW = r.weight != null ? Number(r.weight) : null;
      const unitV = r.volume != null ? Number(r.volume) : null;
      const weeks = demand.get(pid) ?? [];
      skus.push({
        productId: pid,
        sku: r.sku,
        picks: weeks.reduce((sum, w) => sum + w.picks, 0),
        weeklyUnits: weeklyUnits(weeks),
        currentCellId: r.cell_id,
        stockWeightKg: unitW != null ? unitW * qty : null,
        stockVolumeM3: unitV != null ? unitV * qty : null,
        unitWeightKg: unitW,
        size: productSize(r.attributes),
        fixed: fixedReason(pid, r),
      });
    }

    // Eligible: the main cell of one product alone, or an empty cell that no open task uses.
    const mainCells = new Set([...best.values()].map((r) => r.cell_id));
    const cells: SlotCell[] = cellRows
      .filter((c) => {
        const inside = productsIn.get(c.id as string) ?? 0;
        return inside === 0 ? !busy.has(c.id) : inside === 1 && mainCells.has(c.id as string);
      })
      .map((c) => ({
        cellId: c.id as string,
        code: c.code as string,
        aisle: c.aisle,
        bay: c.bay,
        level: c.level,
        maxWeightKg: c.max_weight != null ? Number(c.max_weight) : null,
        maxVolumeM3: c.max_volume != null ? Number(c.max_volume) : null,
        size: cellSize({ length_cm: c.length_cm, width_cm: c.width_cm, height_cm: c.height_cm }),
      }));
    return {
      settings,
      skus,
      cells,
      freeCells: cells.filter((c) => !productsIn.has(c.cellId)),
      codes: new Map(cellRows.map((c) => [c.id as string, c.code as string])),
      quantityByProduct,
      open,
      unaddressedCells: unaddressed.size,
    };
  }
}
