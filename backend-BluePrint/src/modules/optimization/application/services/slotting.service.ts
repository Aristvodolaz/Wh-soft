import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { Sql } from '../../../inventory/application/services/stock-move';
import { classifyAbcXyz } from '../../domain/slotting/abc-xyz';
import {
  PlacementCheck,
  SlotCell,
  SlotSku,
  SlottingMove,
  SlottingPlan,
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

type OpenStep = Awaited<ReturnType<typeof openSlottingSteps>>[number];
type SizedMove = SlottingMove & { quantity: number };

interface Context {
  skus: SlotSku[];
  cells: SlotCell[];
  /** Empty storage cells that no open task uses. */
  freeCells: SlotCell[];
  codes: Map<string, string>;
  /** Units in the product's main cell: all of them move. */
  quantityByProduct: Map<string, number>;
  /** Unfinished relocations of earlier plans. */
  open: OpenStep[];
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
  moves: SlottingMoveView[];
};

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
    const at = buffers.findIndex((c) => validatePlacement(sku, c, move.abc, 1).hard.length === 0);
    return at < 0 ? null : buffers.splice(at, 1)[0].cellId;
  });

  const reasons = new Map<string, string>();
  const chosen: ChainPlan<SizedMove>[] = [];
  const saving = (c: ChainPlan<SizedMove>) => c.steps.reduce((sum, m) => sum + m.savedTravelM, 0);
  const products = (c: ChainPlan<SizedMove>) => new Set(c.steps.map((m) => m.productId));
  let count = 0;
  for (const chain of chains.sort((a, b) => saving(b) - saving(a))) {
    const ids = products(chain);
    let reason = '';
    if (chain.blocked)
      reason = 'Товары меняются местами, а свободной подходящей ячейки для обмена нет';
    else if (saving(chain) <= 0) reason = 'Перемещение не сокращает пробег';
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
        savedTravelM: steps.reduce((sum, s) => sum + s.savedTravelM, 0),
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
    const ctx = await this.loadContext(sql, tenantId, warehouseId, q.windowWeeks ?? 12);
    const plan = planSlotting({
      skus: ctx.skus,
      cells: ctx.cells,
      minSavingsM: q.minSavingsM,
      elapsedMs: Date.now() - started,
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
    const ctx = await this.loadContext(sqlOf(this.dataSource), tenantId, warehouseId, 12);
    const sku = ctx.skus.find((s) => s.productId === productId);
    if (!sku) throw AppException.notFound('Product stock', productId);
    const cell = ctx.cells.find((c) => c.cellId === cellId);
    if (!cell) throw AppException.notFound('Eligible storage cell', cellId);

    const { items } = classifyAbcXyz(ctx.skus);
    const cls = items.find((i) => i.item.productId === productId)!;
    const maxLevel = ctx.cells.reduce((m, c) => Math.max(m, cellLevel(c)), 1);
    const check = validatePlacement(sku, cell, cls.abc, maxLevel);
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
        const steps = chain.steps.map(({ productId, fromCellId, toCellId, savedTravelM }) => ({
          productId,
          fromCellId,
          toCellId,
          savedTravelM,
        }));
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

  private async loadContext(
    sql: Sql,
    tenantId: string,
    warehouseId: string,
    windowWeeks: number,
  ): Promise<Context> {
    const cellRows: Array<Record<string, string | null>> = (await sql.query(
      `
      SELECT c.id, c.code, c.aisle, c.bay, c.level, c.max_weight, c.max_volume
      FROM cells c JOIN zones z ON z.id = c.zone_id
      WHERE c.tenant_id = $1 AND c.warehouse_id = $2
        AND c.is_active = true AND z.is_active = true AND z.type = 'STORAGE'
      ORDER BY c.code, c.id
      `,
      [tenantId, warehouseId],
    )) as Array<Record<string, string | null>>;

    // Stock per (product, cell), all lots together, with unit weight / volume
    const stockRows: Array<Record<string, string | null>> = (await sql.query(
      `
      SELECT ii.product_id, ii.cell_id, SUM(ii.quantity) AS quantity, SUM(ii.reserved_quantity) AS reserved,
             p.sku, p.weight, p.volume
      FROM inventory_items ii JOIN products p ON p.id = ii.product_id
      WHERE ii.tenant_id = $1 AND ii.warehouse_id = $2 AND ii.quantity > 0 AND ii.cell_id IS NOT NULL
      GROUP BY ii.product_id, ii.cell_id, p.id
      ORDER BY ii.product_id, ii.cell_id
      `,
      [tenantId, warehouseId],
    )) as Array<Record<string, string | null>>;

    // Demand over the rolling window: pick lines and weekly units
    const demandRows: Array<Record<string, string>> = (await sql.query(
      `
      SELECT product_id,
             FLOOR((${LOCAL_TODAY} - ${localDay('COALESCE(completed_at, created_at)')}) / 7)::int AS week,
             COUNT(*) AS picks, SUM(quantity) AS units
      FROM inventory_movements
      WHERE tenant_id = $1 AND warehouse_id = $2 AND type = 'OUTBOUND' AND status = 'COMPLETED'
        AND ${localDay('COALESCE(completed_at, created_at)')} > ${LOCAL_TODAY} - ($3::int * 7)
      GROUP BY product_id, 2
      `,
      [tenantId, warehouseId, windowWeeks],
    )) as Array<Record<string, string>>;

    const demand = new Map<string, { picks: number; weekly: number[] }>();
    for (const r of demandRows) {
      const d = demand.get(r.product_id) ?? {
        picks: 0,
        weekly: new Array<number>(windowWeeks).fill(0),
      };
      d.picks += Number(r.picks);
      const idx = windowWeeks - 1 - Number(r.week); // oldest → newest
      if (idx >= 0 && idx < windowWeeks) d.weekly[idx] += Number(r.units);
      demand.set(r.product_id, d);
    }

    // Primary pick cell = the cell holding most units of the product; other cells stay fixed.
    const best = new Map<string, Record<string, string | null>>();
    const quantityByProduct = new Map<string, number>();
    const productsIn = new Map<string, number>();
    for (const r of stockRows) {
      const pid = r.product_id as string;
      const cur = best.get(pid);
      if (!cur || Number(r.quantity) > Number(cur.quantity)) best.set(pid, r);
      productsIn.set(r.cell_id as string, (productsIn.get(r.cell_id as string) ?? 0) + 1);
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
    const fixedReason = (pid: string, row: Record<string, string | null>): string | undefined => {
      if (moving.has(pid)) return 'Уже перемещается';
      if (Number(row.reserved) > 0) return 'Зарезервирован под заказ';
      if (productsIn.get(row.cell_id as string)! > 1) return 'В ячейке несколько товаров';
      if (busy.has(row.cell_id)) return 'По ячейке есть открытое задание';
      return undefined;
    };

    const skus: SlotSku[] = [];
    for (const [pid, r] of best) {
      const qty = Number(r.quantity);
      quantityByProduct.set(pid, qty);
      const unitW = r.weight != null ? Number(r.weight) : null;
      const unitV = r.volume != null ? Number(r.volume) : null;
      const d = demand.get(pid);
      skus.push({
        productId: pid,
        sku: r.sku as string,
        picks: d?.picks ?? 0,
        weeklyUnits: d?.weekly ?? new Array<number>(windowWeeks).fill(0),
        currentCellId: r.cell_id as string,
        stockWeightKg: unitW != null ? unitW * qty : null,
        stockVolumeM3: unitV != null ? unitV * qty : null,
        unitWeightKg: unitW,
        fixed: fixedReason(pid, r),
      });
    }

    // Eligible: the main cell of one product alone, or an empty cell that no open task uses.
    const mainCells = new Set([...best.values()].map((r) => r.cell_id as string));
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
      }));
    return {
      skus,
      cells,
      freeCells: cells.filter((c) => !productsIn.has(c.cellId)),
      codes: new Map(cellRows.map((c) => [c.id as string, c.code as string])),
      quantityByProduct,
      open,
    };
  }
}
