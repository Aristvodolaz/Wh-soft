import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { TaskPriority } from '../../../tasks/domain/entities/task.entity';
import { rowsOf } from '../../../../shared/database/rows-of';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { CellMove } from '../../domain/forecasting/actual-stock';
import { backtest, BacktestReport } from '../../domain/forecasting/backtest';
import {
  DemandPoint,
  enoughHistory,
  trainingDemand,
} from '../../domain/forecasting/demand-history';
import {
  fitHoltWinters,
  forecast,
  HoltWintersFit,
  timeToDepletion,
} from '../../domain/forecasting/holt-winters';
import { Sql } from '../../../inventory/application/services/stock-move';
import {
  cellSize,
  CellSizeRow,
  productSize,
  sizeRefusal,
} from '../../../inventory/domain/cell-fit';
import { DemandHistoryService } from './demand-history.service';
import { lockWarehousePlans, openSlottingSteps } from './slotting-chain';
import { ReplenishmentQueryDto } from '../dto/optimization.dto';
import {
  DEFAULT_SETTINGS,
  replenishmentAutoConfig,
  ReplenishmentSettings,
  ReplenishmentSettingsView,
} from './replenishment-settings';
import { LOCAL_TODAY, localDay, localTime } from '../../../../shared/database/local-day';

export interface ReplenishmentItem {
  productId: string;
  sku: string;
  name: string;
  /** Free stock of the whole warehouse. */
  availableQty: number;
  pickCellId: string | null;
  /** Free stock in the pick cell that is not past its expiry date; the time to zero is counted for it. */
  pickQty: number;
  /** Free stock in other storage cells, from which the pick cell can be refilled. */
  reserveQty: number;
  model: {
    /** Tuned for the product; for rare sales a constant. */
    alpha: number;
    rare: boolean;
    gamma: number | null;
    rmse: number;
    seasonalityUsed: boolean;
    observations: number;
  };
  avgDailyDemand: number;
  /** Point estimate, hours until the pick cell is empty (null = beyond horizon). */
  hoursToZero: number | null;
  /** Conservative (90 % demand quantile) estimate, hours. */
  hoursToZeroConservative: number | null;
  /** Hours we have before replenishment must be DONE (lead time + safety). */
  deadlineHours: number;
  needsReplenishment: boolean;
  urgency: TaskPriority;
  recommendedQty: number;
  openReplenishTask: boolean;
  /** Cell the refill would be taken from. Null: not needed, or nothing to take. */
  sourceCellCode: string | null;
  /** Why the refill is needed, for the manager. Null when it is not. */
  reason: string | null;
  /** Expected error of the forecast for a week. Null: too little history to say anything. */
  confidence: { level: 'HIGH' | 'MEDIUM' | 'LOW'; weeklyErrorPct: number } | null;
}

export interface ReplenishmentForecast {
  warehouseId: string;
  generatedAt: string;
  windowDays: number;
  /** Median of the per-SKU tuned α, without rare sales, whose α is not tuned — shows how this warehouse's demand behaves. */
  medianAlpha: number | null;
  items: ReplenishmentItem[];
}

const Z_90 = 1.2816;
/** Goods in these zones are in transit, not a stock to pick or refill from. */
const NOT_STORAGE = `('RECEIVING','SHIPPING','STAGING','RETURNS')`;

/** Quantity of open tasks that move goods, by their column for the cell. Orders reserve stock themselves. */
const MOVING = `t.tenant_id = $1 AND t.status IN ('PENDING','ASSIGNED','IN_PROGRESS')`;

/**
 * The best row to refill from: FEFO, as in order reservation, without expired lots and without goods that
 * another open task will take away. `product` and `pickCell` are SQL expressions.
 */
const source = (product: string, pickCell: string) => `
  SELECT * FROM (
    SELECT ii.cell_id, c.code, ii.lot_number, ii.expiry_date::text AS expiry_date, ii.created_at, ii.id,
           ii.quantity - ii.reserved_quantity - COALESCE((
             SELECT SUM(t.quantity) FROM tasks t
             WHERE ${MOVING} AND t.type IN ('TRANSFER','REPLENISH')
               AND t.from_cell_id = ii.cell_id AND t.product_id = ii.product_id), 0) AS free
    FROM inventory_items ii
    JOIN cells c ON c.id = ii.cell_id AND c.is_active
    JOIN zones z ON z.id = c.zone_id AND z.is_active AND z.type NOT IN ${NOT_STORAGE}
    WHERE ii.tenant_id = $1 AND ii.warehouse_id = $2 AND ii.product_id = ${product} AND ii.cell_id <> ${pickCell}
      AND ii.quantity > ii.reserved_quantity AND (ii.expiry_date IS NULL OR ii.expiry_date >= ${LOCAL_TODAY})
  ) row WHERE free > 0
  ORDER BY expiry_date NULLS LAST, created_at, id LIMIT 1`;

/**
 * Units of the product that still fit into the cell (null = no limit) and units already on the way to it.
 * The only place where replenishment asks about the capacity of a cell. Goods of open tasks count as lying there.
 * No room at all when one unit is bigger than the cell.
 */
async function cellRoom(
  sql: Sql,
  tenantId: string,
  cellId: string,
  productId: string,
): Promise<{ code: string; room: number; coming: number } | null> {
  const [row] = (await sql.query(
    `WITH load AS (
       SELECT product_id, quantity, false AS coming FROM inventory_items
       WHERE tenant_id = $1 AND cell_id = $2 AND quantity > 0
       UNION ALL
       SELECT t.product_id, t.quantity, true FROM tasks t
       WHERE ${MOVING} AND t.type IN ('TRANSFER','REPLENISH','PUT_AWAY') AND t.to_cell_id = $2 AND t.quantity > 0
     )
     SELECT c.code, c.length_cm, c.width_cm, c.height_cm, p.attributes,
            COALESCE(SUM(l.quantity) FILTER (WHERE l.coming AND l.product_id = $3), 0) AS coming,
            FLOOR(LEAST(
              (c.max_weight - COALESCE(SUM(l.quantity * COALESCE(o.weight, 0)), 0)) / NULLIF(p.weight, 0),
              (c.max_volume - COALESCE(SUM(l.quantity * COALESCE(o.volume, 0)), 0)) / NULLIF(p.volume, 0))) AS room
     FROM cells c
     JOIN products p ON p.id = $3 AND p.tenant_id = c.tenant_id
     LEFT JOIN load l ON true
     LEFT JOIN products o ON o.id = l.product_id
     WHERE c.id = $2 AND c.tenant_id = $1
     GROUP BY c.id, p.id`,
    [tenantId, cellId, productId],
  )) as Array<
    CellSizeRow & {
      code: string;
      coming: string;
      room: string | null;
      attributes: Record<string, unknown>;
    }
  >;
  if (!row) return null;
  const tooBig = sizeRefusal(productSize(row.attributes), cellSize(row), row.code) !== null;
  return {
    code: row.code,
    coming: Number(row.coming),
    room: tooBig ? 0 : row.room === null ? Infinity : Number(row.room),
  };
}

/** "Нужно пополнить" in the words of the manager; also the description of the task. */
function explain(item: ReplenishmentItem): string {
  const { avgDailyDemand: perDay } = item;
  const demand = perDay.toLocaleString('ru-RU', { maximumFractionDigits: perDay < 10 ? 1 : 0 });
  if (item.pickQty <= 0) return `Ячейка отбора пуста, расход около ${demand} в день.`;
  return (
    `В ячейке отбора ${item.pickQty}, расход около ${demand} в день. ` +
    `При повышенном спросе хватит на ${Math.floor(item.hoursToZeroConservative ?? 0)} ч, ` +
    `а пополнить нужно за ${item.deadlineHours} ч.`
  );
}

/** Fits kept in memory, about 1 KB each. */
const MAX_FITS = 20_000;

@Injectable()
export class ReplenishmentService {
  private readonly fits = new Map<string, HoltWintersFit>();
  private readonly checks = new Map<string, Promise<BacktestReport>>();
  private readonly logger = new Logger(ReplenishmentService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly history: DemandHistoryService,
  ) {}

  async settings(tenantId: string, warehouseId: string): Promise<ReplenishmentSettingsView> {
    const [row]: ReplenishmentSettings[] = await this.dataSource.query(
      `SELECT auto_enabled AS "autoEnabled", lead_time_hours AS "leadTimeHours", safety_hours AS "safetyHours"
       FROM replenishment_settings WHERE tenant_id = $1 AND warehouse_id = $2`,
      [tenantId, warehouseId],
    );
    const { enabled, intervalMs } = replenishmentAutoConfig();
    return {
      ...(row ?? DEFAULT_SETTINGS),
      serverEnabled: enabled,
      intervalMinutes: Math.round(intervalMs / 60_000),
    };
  }

  async saveSettings(
    tenantId: string,
    warehouseId: string,
    s: ReplenishmentSettings,
  ): Promise<ReplenishmentSettingsView> {
    const saved = rowsOf(
      await this.dataSource.query(
        `INSERT INTO replenishment_settings (tenant_id, warehouse_id, auto_enabled, lead_time_hours, safety_hours)
         SELECT tenant_id, id, $3, $4, $5 FROM warehouses WHERE tenant_id = $1 AND id = $2
         ON CONFLICT (tenant_id, warehouse_id) DO UPDATE SET auto_enabled = EXCLUDED.auto_enabled,
           lead_time_hours = EXCLUDED.lead_time_hours, safety_hours = EXCLUDED.safety_hours, updated_at = now()
         RETURNING warehouse_id`,
        [tenantId, warehouseId, s.autoEnabled, s.leadTimeHours, s.safetyHours],
      ),
    );
    if (!saved.length) throw AppException.notFound('Warehouse', warehouseId, 'Склад не найден');
    return this.settings(tenantId, warehouseId);
  }

  /** Demand of the last `days` whole days and of today: shipped by the system, and loaded from a file. */
  private async demand(
    tenantId: string,
    warehouseId: string,
    days: number,
  ): Promise<{ own: DemandPoint[]; loaded: DemandPoint[] }> {
    const own: Array<{ productId: string; day: string; qty: string }> = await this.dataSource.query(
      // One day more than asked: the first one is cut by the hour of this query.
      `SELECT product_id AS "productId",
              to_char(${localDay('COALESCE(completed_at, created_at)')}, 'YYYY-MM-DD') AS day,
              SUM(quantity) AS qty
       FROM inventory_movements
       WHERE tenant_id = $1 AND warehouse_id = $2
         AND type = 'OUTBOUND' AND status = 'COMPLETED'
         AND COALESCE(completed_at, created_at) >= NOW() - ($3 || ' days')::interval
       GROUP BY product_id, 2`,
      [tenantId, warehouseId, String(days + 1)],
    );
    return {
      own: own.map((r) => ({ ...r, qty: Number(r.qty) })),
      loaded: await this.history.load(tenantId, warehouseId, days),
    };
  }

  /** The forecast checked on the history of the warehouse. A second request for it waits for the first. */
  accuracy(
    tenantId: string,
    warehouseId: string,
    { maxWindows = 4, stepDays = 7, actualStock = false } = {},
  ): Promise<BacktestReport> {
    const key = `${tenantId}|${warehouseId}|${maxWindows}|${stepDays}|${actualStock}`;
    let check = this.checks.get(key);
    if (!check) {
      check = this.runAccuracy(tenantId, warehouseId, maxWindows, stepDays, actualStock).finally(
        () => this.checks.delete(key),
      );
      this.checks.set(key, check);
    }
    return check;
  }

  private async runAccuracy(
    tenantId: string,
    warehouseId: string,
    maxWindows: number,
    stepDays: number,
    actualStock: boolean,
  ): Promise<BacktestReport> {
    const { today } = await this.clock(tenantId);
    // Windows are counted back from the last record, and a file may end long before today.
    const { to } = await this.history.summary(tenantId, warehouseId);
    const silent = to ? Math.max(0, (Date.parse(today) - Date.parse(to)) / 86_400_000) : 0;
    const days = Math.min(365, 90 + 7 + stepDays * (maxWindows - 1) + silent);
    const { own, loaded } = await this.demand(tenantId, warehouseId, days);
    const products: Array<{ id: string; sku: string; group: string | null }> =
      await this.dataSource.query(
        `SELECT id, sku, COALESCE(attributes->>'category', attributes->>'group') AS "group"
         FROM products WHERE tenant_id = $1`,
        [tenantId],
      );
    return backtest(
      {
        own,
        loaded,
        products: new Map(products.map((p) => [p.id, { sku: p.sku, group: p.group ?? undefined }])),
        today,
        stepDays,
        maxWindows,
        cells: actualStock ? await this.cellMoves(tenantId, warehouseId, days) : undefined,
      },
      () => new Promise((resolve) => setImmediate(resolve)),
    );
  }

  /**
   * Stock of every cell at the start of the period and its movements by day. The stock of the past is not kept, so
   * it is today's stock with the movements taken back; every change of stock writes one.
   */
  private async cellMoves(
    tenantId: string,
    warehouseId: string,
    days: number,
  ): Promise<CellMove[]> {
    const rows: Array<Omit<CellMove, 'qty'> & { qty: string }> = await this.dataSource.query(
      `WITH m AS (
         SELECT product_id, from_cell_id, to_cell_id, type, quantity,
                ${localDay('COALESCE(completed_at, created_at)')} AS day,
                -- A stock count keeps its direction only in the note.
                substring(notes FROM '^before=[0-9]+;after=([0-9]+)')::int
                  - substring(notes FROM '^before=([0-9]+);after=')::int AS counted
         FROM inventory_movements
         WHERE tenant_id = $1 AND warehouse_id = $2 AND status = 'COMPLETED'
           AND COALESCE(completed_at, created_at) >= NOW() - ($3 || ' days')::interval
       ), moves AS (
         SELECT product_id, from_cell_id AS cell, day,
                CASE WHEN type = 'OUTBOUND' THEN 'sale' ELSE 'out' END AS kind, quantity AS qty
         FROM m WHERE from_cell_id IS NOT NULL AND from_cell_id IS DISTINCT FROM to_cell_id
         UNION ALL
         SELECT product_id, to_cell_id, day, 'in', quantity
         FROM m WHERE to_cell_id IS NOT NULL AND to_cell_id IS DISTINCT FROM from_cell_id
         UNION ALL
         SELECT product_id, to_cell_id, day, CASE WHEN counted < 0 THEN 'out' ELSE 'in' END, abs(counted)
         FROM m WHERE from_cell_id = to_cell_id AND counted <> 0
       ), opening AS (
         SELECT product_id, cell, SUM(qty) AS qty FROM (
           SELECT product_id, cell_id AS cell, quantity AS qty FROM inventory_items
           WHERE tenant_id = $1 AND warehouse_id = $2 AND cell_id IS NOT NULL
           UNION ALL
           SELECT product_id, cell, CASE WHEN kind = 'in' THEN -qty ELSE qty END FROM moves
         ) back GROUP BY 1, 2
       )
       SELECT product_id AS "productId", cell, to_char(day, 'YYYY-MM-DD') AS day, kind, SUM(qty) AS qty
       FROM moves GROUP BY 1, 2, 3, 4
       UNION ALL
       -- Below zero the movements are not complete: such a cell stays unknown.
       SELECT product_id, cell, to_char(${localDay("NOW() - ($3 || ' days')::interval")}, 'YYYY-MM-DD'), 'stock', qty
       FROM opening WHERE qty >= 0`,
      [tenantId, warehouseId, String(days + 1)],
    );
    return rows.map((row) => ({ ...row, qty: Number(row.qty) }));
  }

  /** Calendar day of the organisation and the part of it that has passed. */
  private async clock(tenantId: string): Promise<{ today: string; passed: number }> {
    const [row]: Array<{ today: string; passed: number }> = await this.dataSource.query(
      `SELECT to_char(${LOCAL_TODAY}, 'YYYY-MM-DD') AS today,
              (EXTRACT(EPOCH FROM ${localTime('NOW()')}::time) / 86400)::float8 AS passed`,
      [tenantId],
    );
    return row;
  }

  async forecast(
    tenantId: string,
    warehouseId: string,
    q: ReplenishmentQueryDto = {},
  ): Promise<ReplenishmentForecast> {
    const windowDays = q.windowDays ?? 90;
    const settings = await this.settings(tenantId, warehouseId);
    const leadH = q.leadTimeHours ?? settings.leadTimeHours;
    const safetyH = q.safetyHours ?? settings.safetyHours;
    const horizonDays = 60;
    const { own, loaded } = await this.demand(tenantId, warehouseId, windowDays);

    const stockRows: Array<{
      product_id: string;
      sku: string;
      name: string;
      available: string;
      max_stock_level: number | null;
      min_stock_level: number;
      pick_cell_id: string | null;
      pick_qty: string | null;
      reserve_qty: string | null;
    }> = await this.dataSource.query(
      // Pick cell: where the goods are shipped from, else the fullest cell. An empty cell counts only if
      // shipments emptied it: after a relocation the old cell must not be refilled.
      `
      WITH stock AS (
        SELECT ii.product_id, ii.cell_id, SUM(ii.quantity) AS qty,
               COALESCE(SUM(ii.quantity - ii.reserved_quantity)
                 FILTER (WHERE ii.expiry_date IS NULL OR ii.expiry_date >= ${LOCAL_TODAY}), 0) AS usable
        FROM inventory_items ii
        JOIN cells c ON c.id = ii.cell_id AND c.is_active
        JOIN zones z ON z.id = c.zone_id AND z.is_active AND z.type NOT IN ${NOT_STORAGE}
        WHERE ii.tenant_id = $1 AND ii.warehouse_id = $2
        GROUP BY 1, 2
      ), left_cell AS (
        SELECT product_id, from_cell_id AS cell_id, SUM(quantity) FILTER (WHERE type = 'OUTBOUND') AS shipped,
               MAX(completed_at) FILTER (WHERE type = 'OUTBOUND') AS last_shipped,
               MAX(completed_at) FILTER (WHERE type = 'TRANSFER') AS last_moved
        FROM inventory_movements
        WHERE tenant_id = $1 AND warehouse_id = $2 AND status = 'COMPLETED' AND from_cell_id IS NOT NULL
          AND type IN ('OUTBOUND', 'TRANSFER')
          AND completed_at >= NOW() - ($3 || ' days')::interval
        GROUP BY 1, 2
      ), ranked AS (
        SELECT s.*, SUM(s.usable) OVER (PARTITION BY s.product_id) - s.usable AS reserve,
               ROW_NUMBER() OVER (PARTITION BY s.product_id
                 -- NULL (never shipped from) would sort first.
                 ORDER BY COALESCE(s.qty > 0 OR l.last_shipped > COALESCE(l.last_moved, '-infinity'), false) DESC,
                          COALESCE(l.shipped, 0) DESC, s.qty DESC, s.cell_id) AS n
        FROM stock s LEFT JOIN left_cell l USING (product_id, cell_id)
      )
      SELECT p.id AS product_id, p.sku, p.name, p.max_stock_level, p.min_stock_level,
             COALESCE(SUM(ii.quantity - ii.reserved_quantity), 0) AS available,
             r.cell_id AS pick_cell_id, r.usable AS pick_qty, r.reserve AS reserve_qty
      FROM products p
      JOIN inventory_items ii ON ii.product_id = p.id AND ii.tenant_id = p.tenant_id
      LEFT JOIN ranked r ON r.product_id = p.id AND r.n = 1
      WHERE p.tenant_id = $1 AND ii.warehouse_id = $2 AND p.is_active = true
      GROUP BY p.id, r.cell_id, r.usable, r.reserve
      `,
      [tenantId, warehouseId, String(windowDays)],
    );

    const openTasks: Array<{ product_id: string }> = await this.dataSource.query(
      `SELECT DISTINCT product_id FROM tasks
       WHERE tenant_id = $1 AND warehouse_id = $2 AND type = 'REPLENISH'
         AND status IN ('PENDING','ASSIGNED','IN_PROGRESS') AND product_id IS NOT NULL`,
      [tenantId, warehouseId],
    );
    const openSet = new Set(openTasks.map((t) => t.product_id));

    const { today, passed } = await this.clock(tenantId);
    const training = trainingDemand(own, loaded, today, windowDays);

    const items: ReplenishmentItem[] = [];
    for (const [index, s] of stockRows.entries()) {
      // Fitting 5000 SKUs takes seconds of CPU: let other requests in between.
      if (index % 50 === 49) await new Promise((resolve) => setImmediate(resolve));
      const series = training.series(s.product_id);
      const fit = this.fit(series, windowDays);
      const calendar = forecast(fit, training.idle + horizonDays + 1).slice(training.idle);
      // The next 24 hours are the rest of today and the beginning of tomorrow: on Sunday evening that is Monday.
      const daily = calendar
        .slice(0, horizonDays)
        .map((qty, i) => qty * (1 - passed) + calendar[i + 1] * passed);
      const available = Number(s.available);
      const pickQty = s.pick_cell_id ? Number(s.pick_qty) : available;

      const point = timeToDepletion(pickQty, daily);
      const safe = timeToDepletion(pickQty, daily, fit.residualStd, Z_90);
      const toHours = (d: number | null): number | null =>
        d === null ? null : Math.round(d * 24 * 10) / 10;
      const hoursToZero = toHours(point);
      const hoursSafe = toHours(safe);
      const deadlineHours = leadH + safetyH;

      const avgDaily = daily.slice(0, 7).reduce((a, b) => a + b, 0) / 7;
      const needs = series.some((v) => v > 0) && hoursSafe !== null && hoursSafe <= deadlineHours;

      const target =
        s.max_stock_level ??
        Math.ceil(
          (avgDaily * (leadH + safetyH)) / 24 +
            avgDaily * 7 +
            Z_90 * fit.residualStd * Math.sqrt(7),
        );
      const recommended = Math.max(0, Math.ceil(target - pickQty));

      let urgency = TaskPriority.NORMAL;
      if (hoursSafe !== null) {
        if (hoursSafe <= leadH * 0.5 || pickQty <= 0) urgency = TaskPriority.URGENT;
        else if (hoursSafe <= leadH) urgency = TaskPriority.HIGH;
      }

      const weeklyError = (fit.residualStd * Math.sqrt(7)) / (avgDaily * 7);

      items.push({
        productId: s.product_id,
        sku: s.sku,
        name: s.name,
        availableQty: available,
        pickCellId: s.pick_cell_id,
        pickQty,
        reserveQty: Number(s.reserve_qty ?? 0),
        model: {
          alpha: fit.alpha,
          rare: fit.rare,
          gamma: fit.gamma,
          rmse: Math.round(fit.rmse * 100) / 100,
          seasonalityUsed: fit.seasonalityUsed,
          observations: fit.n,
        },
        avgDailyDemand: Math.round(avgDaily * 100) / 100,
        hoursToZero,
        hoursToZeroConservative: hoursSafe,
        deadlineHours,
        needsReplenishment: needs && recommended > 0,
        urgency,
        recommendedQty: recommended,
        openReplenishTask: openSet.has(s.product_id),
        sourceCellCode: null,
        reason: null,
        confidence:
          enoughHistory(series) && avgDaily > 0
            ? {
                level: weeklyError <= 0.2 ? 'HIGH' : weeklyError <= 0.5 ? 'MEDIUM' : 'LOW',
                weeklyErrorPct: Math.round(weeklyError * 100),
              }
            : null,
      });
    }

    const due = items.filter((i) => i.needsReplenishment);
    const sources: Array<{ product_id: string; code: string }> = await this.dataSource.query(
      `SELECT due.product_id, src.code
       FROM unnest($3::uuid[], $4::uuid[]) AS due(product_id, pick_cell_id)
       CROSS JOIN LATERAL (${source('due.product_id', 'due.pick_cell_id')}) src`,
      [tenantId, warehouseId, due.map((i) => i.productId), due.map((i) => i.pickCellId)],
    );
    const codes = new Map(sources.map((row) => [row.product_id, row.code]));
    for (const item of due) {
      item.sourceCellCode = codes.get(item.productId) ?? null;
      item.reason = explain(item);
    }

    items.sort(
      (a, b) => (a.hoursToZeroConservative ?? Infinity) - (b.hoursToZeroConservative ?? Infinity),
    );
    const alphas = items
      .filter((i) => !i.model.rare && i.model.observations > 0 && i.avgDailyDemand > 0)
      .map((i) => i.model.alpha)
      .sort((a, b) => a - b);

    return {
      warehouseId,
      generatedAt: new Date().toISOString(),
      windowDays,
      medianAlpha: alphas.length ? alphas[Math.floor(alphas.length / 2)] : null,
      items,
    };
  }

  /** The series ends yesterday, so within a day the same product gives the same answer. */
  private fit(series: number[], window: number): HoltWintersFit {
    const key = `${window}:${series.join()}`;
    let fit = this.fits.get(key);
    if (!fit) {
      fit = fitHoltWinters(series, { window });
      if (this.fits.size >= MAX_FITS) this.fits.clear();
      this.fits.set(key, fit);
    }
    return fit;
  }

  /**
   * Create REPLENISH tasks BEFORE the cell is empty. The warehouse lock makes simultaneous runs (scheduler
   * replicas, the button) wait for each other, so a SKU gets one open task. No task without a stock row to
   * take from: the worker could not finish it.
   */
  async generateTasks(
    tenantId: string,
    warehouseId: string,
    q: ReplenishmentQueryDto = {},
  ): Promise<{ created: number; skipped: number; taskIds: string[] }> {
    const fc = await this.forecast(tenantId, warehouseId, q);
    const candidates = fc.items.filter((i) => i.needsReplenishment);
    const taskIds: string[] = [];

    await this.dataSource.transaction(async (manager) => {
      const sql = {
        query: async (text: string, params?: unknown[]) =>
          rowsOf(await manager.query(text, params)),
      };
      await lockWarehousePlans(sql, warehouseId);
      const open = (await sql.query(
        `SELECT product_id FROM tasks
         WHERE tenant_id = $1 AND warehouse_id = $2 AND type = 'REPLENISH'
           AND status IN ('PENDING','ASSIGNED','IN_PROGRESS') AND product_id IS NOT NULL`,
        [tenantId, warehouseId],
      )) as Array<{ product_id: string }>;
      const moving = await openSlottingSteps(sql, tenantId, warehouseId);
      const busy = new Set([...open.map((t) => t.product_id), ...moving.map((m) => m.productId)]);

      for (const it of candidates) {
        if (busy.has(it.productId) || !it.pickCellId) continue;
        const [from] = (await sql.query(source('$3', '$4'), [
          tenantId,
          warehouseId,
          it.productId,
          it.pickCellId,
        ])) as Array<{
          cell_id: string;
          code: string;
          free: number;
          lot_number: string | null;
          expiry_date: string | null;
        }>;
        const target = await cellRoom(sql, tenantId, it.pickCellId, it.productId);
        if (!from || !target) continue;
        const quantity = Math.min(
          it.recommendedQty - target.coming,
          Number(from.free),
          target.room,
        );
        if (quantity < 1) continue;
        const dueAt = new Date(
          Date.now() + Math.max(0, it.hoursToZeroConservative ?? 0) * 3_600_000,
        );
        const [task] = (await sql.query(
          `INSERT INTO tasks (tenant_id, warehouse_id, type, priority, title, description, product_id, quantity,
                              from_cell_id, to_cell_id, due_at, metadata)
           SELECT $1, $2, 'REPLENISH', $3::task_priority_enum, left($4, 255), $5, p.id, $7, $8, $9, $10,
                  jsonb_strip_nulls($11::jsonb || jsonb_build_object('barcode', COALESCE(p.barcode, p.sku)))
           FROM products p WHERE p.id = $6 AND p.tenant_id = $1
           RETURNING id`,
          [
            tenantId,
            warehouseId,
            it.urgency,
            `Пополнить ${it.sku}: ${from.code} → ${target.code}`,
            it.reason,
            it.productId,
            quantity,
            from.cell_id,
            it.pickCellId,
            dueAt,
            JSON.stringify({
              source: 'predictive-replenishment',
              alpha: it.model.alpha,
              sku: it.sku,
              fromCellCode: from.code,
              toCellCode: target.code,
              lotNumber: from.lot_number,
              expiryDate: from.expiry_date,
            }),
          ],
        )) as Array<{ id: string }>;
        taskIds.push(task.id);
      }
    });
    const skipped = candidates.length - taskIds.length;
    this.logger.log(
      `Predictive replenishment: ${taskIds.length} tasks created, ${skipped} skipped (tenant ${tenantId})`,
    );
    return { created: taskIds.length, skipped, taskIds };
  }
}
