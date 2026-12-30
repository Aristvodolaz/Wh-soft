import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { TaskPriority } from '../../../tasks/domain/entities/task.entity';
import { rowsOf } from '../../../../shared/database/rows-of';
import {
  buildDailySeries,
  fitHoltWinters,
  forecast,
  HoltWintersFit,
  observedPeriod,
  timeToDepletion,
} from '../../domain/forecasting/holt-winters';
import { DemandHistoryService } from './demand-history.service';
import { lockWarehousePlans, openSlottingSteps } from './slotting-chain';
import { ReplenishmentQueryDto } from '../dto/optimization.dto';
import { LOCAL_TODAY, SELECT_TODAY, localDay } from '../../../../shared/database/local-day';

export interface ReplenishmentItem {
  productId: string;
  sku: string;
  name: string;
  /** Free stock of the whole warehouse. */
  availableQty: number;
  pickCellId: string | null;
  /** Free stock in the pick cell; the time to zero is counted for it. */
  pickQty: number;
  /** Free stock in other storage cells, from which the pick cell can be refilled. */
  reserveQty: number;
  model: {
    alpha: number;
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
}

export interface ReplenishmentForecast {
  warehouseId: string;
  generatedAt: string;
  windowDays: number;
  /** Median of the per-SKU tuned α — shows how this warehouse's demand behaves. */
  medianAlpha: number | null;
  items: ReplenishmentItem[];
}

const Z_90 = 1.2816;
/** Goods in these zones are in transit, not a stock to pick or refill from. */
const NOT_STORAGE = `('RECEIVING','SHIPPING','STAGING','RETURNS')`;

/** The best row to refill from: FEFO, as in order reservation, without expired lots. $3 product, $4 pick cell. */
const SOURCE = `
  SELECT ii.cell_id, c.code, ii.quantity - ii.reserved_quantity AS free, ii.lot_number, ii.expiry_date::text AS expiry_date
  FROM inventory_items ii
  JOIN cells c ON c.id = ii.cell_id AND c.is_active
  JOIN zones z ON z.id = c.zone_id AND z.is_active AND z.type NOT IN ${NOT_STORAGE}
  WHERE ii.tenant_id = $1 AND ii.warehouse_id = $2 AND ii.product_id = $3 AND ii.cell_id <> $4
    AND ii.quantity > ii.reserved_quantity AND (ii.expiry_date IS NULL OR ii.expiry_date >= ${LOCAL_TODAY})
  ORDER BY ii.expiry_date NULLS LAST, ii.created_at, ii.id LIMIT 1`;

/** Units of the product that still fit into the cell; null = no limit. $1 tenant, $2 cell, $3 product. */
const ROOM = `
  SELECT c.code, FLOOR(LEAST(
    (c.max_weight - COALESCE(SUM(i.quantity * COALESCE(o.weight, 0)), 0)) / NULLIF(p.weight, 0),
    (c.max_volume - COALESCE(SUM(i.quantity * COALESCE(o.volume, 0)), 0)) / NULLIF(p.volume, 0))) AS room
  FROM cells c
  JOIN products p ON p.id = $3 AND p.tenant_id = c.tenant_id
  LEFT JOIN inventory_items i ON i.cell_id = c.id AND i.tenant_id = c.tenant_id AND i.quantity > 0
  LEFT JOIN products o ON o.id = i.product_id
  WHERE c.id = $2 AND c.tenant_id = $1
  GROUP BY c.id, p.id`;

/** Fits kept in memory, about 1 KB each. */
const MAX_FITS = 20_000;

@Injectable()
export class ReplenishmentService {
  private readonly fits = new Map<string, HoltWintersFit>();
  private readonly logger = new Logger(ReplenishmentService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly history: DemandHistoryService,
  ) {}

  async forecast(
    tenantId: string,
    warehouseId: string,
    q: ReplenishmentQueryDto = {},
  ): Promise<ReplenishmentForecast> {
    const windowDays = q.windowDays ?? 90;
    const leadH = q.leadTimeHours ?? 24;
    const safetyH = q.safetyHours ?? 12;
    const horizonDays = 60;

    const demandRows: Array<{ product_id: string; day: string; qty: string }> =
      await this.dataSource.query(
        `
        SELECT product_id,
               to_char(${localDay('COALESCE(completed_at, created_at)')}, 'YYYY-MM-DD') AS day,
               SUM(quantity) AS qty
        FROM inventory_movements
        WHERE tenant_id = $1 AND warehouse_id = $2
          AND type = 'OUTBOUND' AND status = 'COMPLETED'
          AND COALESCE(completed_at, created_at) >= NOW() - ($3 || ' days')::interval
        GROUP BY product_id, 2
        `,
        [tenantId, warehouseId, String(windowDays)],
      );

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
               SUM(ii.quantity - ii.reserved_quantity) AS free,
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
                 ORDER BY (s.qty > 0 OR l.last_shipped > COALESCE(l.last_moved, '-infinity')) DESC,
                          COALESCE(l.shipped, 0) DESC, s.qty DESC, s.cell_id) AS n
        FROM stock s LEFT JOIN left_cell l USING (product_id, cell_id)
      )
      SELECT p.id AS product_id, p.sku, p.name, p.max_stock_level, p.min_stock_level,
             COALESCE(SUM(ii.quantity - ii.reserved_quantity), 0) AS available,
             r.cell_id AS pick_cell_id, r.free AS pick_qty, r.reserve AS reserve_qty
      FROM products p
      JOIN inventory_items ii ON ii.product_id = p.id AND ii.tenant_id = p.tenant_id
      LEFT JOIN ranked r ON r.product_id = p.id AND r.n = 1
      WHERE p.tenant_id = $1 AND ii.warehouse_id = $2 AND p.is_active = true
      GROUP BY p.id, r.cell_id, r.free, r.reserve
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

    const [{ today }] = await this.dataSource.query(SELECT_TODAY, [tenantId]);
    const byProduct = new Map<string, Array<{ day: string; qty: number }>>();
    const loaded = await this.history.loadForForecast(
      tenantId,
      warehouseId,
      windowDays,
      demandRows,
    );
    for (const r of [...demandRows, ...loaded]) {
      const list = byProduct.get(r.product_id) ?? [];
      list.push({ day: r.day, qty: Number(r.qty) });
      byProduct.set(r.product_id, list);
    }

    const period = observedPeriod(
      [...demandRows, ...loaded].map((r) => r.day),
      today,
      demandRows.length > 0,
    );
    const seriesDays = Math.min(windowDays, period.length);

    const items: ReplenishmentItem[] = [];
    for (const [index, s] of stockRows.entries()) {
      // Fitting 5000 SKUs takes seconds of CPU: let other requests in between.
      if (index % 50 === 49) await new Promise((resolve) => setImmediate(resolve));
      const rows = byProduct.get(s.product_id) ?? [];
      const series = buildDailySeries(rows, period.end, seriesDays);
      const fit = this.fit(series, windowDays);
      const daily = forecast(fit, period.idle + horizonDays).slice(period.idle);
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
      });
    }

    items.sort(
      (a, b) => (a.hoursToZeroConservative ?? Infinity) - (b.hoursToZeroConservative ?? Infinity),
    );
    const alphas = items
      .filter((i) => i.model.observations > 0 && i.avgDailyDemand > 0)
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
        const [source] = (await sql.query(SOURCE, [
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
        const [target] = (await sql.query(ROOM, [tenantId, it.pickCellId, it.productId])) as Array<{
          code: string;
          room: string | null;
        }>;
        if (!source || !target) continue;
        const quantity = Math.min(
          it.recommendedQty,
          Number(source.free),
          target.room === null ? Infinity : Number(target.room),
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
            `Пополнить ${it.sku}: ${source.code} → ${target.code}`,
            `Прогноз обнуления через ${it.hoursToZero ?? '—'} ч (консервативно ${it.hoursToZeroConservative} ч). ` +
              `Модель: α=${it.model.alpha}${it.model.seasonalityUsed ? ', сезонность 7д' : ''}.`,
            it.productId,
            quantity,
            source.cell_id,
            it.pickCellId,
            dueAt,
            JSON.stringify({
              source: 'predictive-replenishment',
              alpha: it.model.alpha,
              sku: it.sku,
              fromCellCode: source.code,
              toCellCode: target.code,
              lotNumber: source.lot_number,
              expiryDate: source.expiry_date,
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
