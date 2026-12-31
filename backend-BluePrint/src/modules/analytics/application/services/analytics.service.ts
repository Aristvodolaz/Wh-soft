import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  DashboardResponseDto,
  EmployeeKpiDto,
  InventorySummaryDto,
  OrdersSummaryDto,
  PerformanceDto,
  TasksSummaryDto,
  TaskTypeBreakdownDto,
  WarehouseUtilizationDto,
} from '../dto/analytics-response.dto';
import { instantOf, LOCAL_TODAY } from '../../../../shared/database/local-day';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { MIN_TIMED_TASKS } from '../../../optimization/application/services/employee-card.service';
import {
  CELL_USE,
  onTimePct,
  pickAccuracy,
  staffLoad,
  stockTurnover,
  taskMinutes,
} from './kpi-sql';
import { isDay } from './reports.service';

const MONTH_AGO = `(NOW() - INTERVAL '30 days')`;

@Injectable()
export class AnalyticsService {
  private readonly logger = new Logger(AnalyticsService.name);

  private readonly running = new Map<string, Promise<unknown>>();

  constructor(private readonly dataSource: DataSource) {}

  /**
   * One change event makes every open dashboard ask for the same numbers at once: they share one calculation.
   * Only a calculation still in progress is shared, nothing is kept after it.
   */
  private shared<T>(key: string, calculate: () => Promise<T>): Promise<T> {
    let result = this.running.get(key) as Promise<T> | undefined;
    if (!result) {
      result = calculate().finally(() => this.running.delete(key));
      this.running.set(key, result);
    }
    return result;
  }

  // ── Dashboard ─────────────────────────────────────────────────────────────────

  getDashboard(tenantId: string, warehouseId: string): Promise<DashboardResponseDto> {
    return this.shared(`dashboard|${tenantId}|${warehouseId}`, () =>
      this.loadDashboard(tenantId, warehouseId),
    );
  }

  private async loadDashboard(
    tenantId: string,
    warehouseId: string,
  ): Promise<DashboardResponseDto> {
    const [orders, inventory, tasks, utilization] = await Promise.all([
      this.getOrdersSummary(tenantId, warehouseId),
      this.getInventorySummary(tenantId, warehouseId),
      this.getTasksSummary(tenantId, warehouseId),
      this.getWarehouseUtilization(tenantId, warehouseId),
    ]);

    return {
      warehouseId,
      generatedAt: new Date().toISOString(),
      orders,
      inventory,
      tasks,
      utilization,
    };
  }

  // ── Orders Summary ────────────────────────────────────────────────────────────

  async getOrdersSummary(tenantId: string, warehouseId: string): Promise<OrdersSummaryDto> {
    const rows = await this.dataSource.query(
      `
      SELECT
        COUNT(*)                                                       AS total,
        COUNT(*) FILTER (WHERE status = 'DRAFT')                      AS draft,
        COUNT(*) FILTER (WHERE status = 'CONFIRMED')                   AS confirmed,
        COUNT(*) FILTER (WHERE status = 'IN_PICKING')                  AS in_picking,
        COUNT(*) FILTER (WHERE status = 'PICKED')                      AS picked,
        COUNT(*) FILTER (WHERE status = 'IN_PACKING')                  AS in_packing,
        COUNT(*) FILTER (WHERE status = 'PACKED')                      AS packed,
        COUNT(*) FILTER (WHERE status = 'SHIPPED')                     AS shipped,
        COUNT(*) FILTER (WHERE status = 'DELIVERED')                   AS delivered,
        COUNT(*) FILTER (WHERE status = 'CANCELLED')                   AS cancelled,
        COUNT(*) FILTER (WHERE status = 'RETURNED')                    AS returned
      FROM orders
      WHERE tenant_id = $1
        AND warehouse_id = $2
        AND created_at >= NOW() - INTERVAL '30 days'
      `,
      [tenantId, warehouseId],
    );

    const r = rows[0];
    return {
      total: Number(r.total),
      draft: Number(r.draft),
      confirmed: Number(r.confirmed),
      inPicking: Number(r.in_picking),
      picked: Number(r.picked),
      inPacking: Number(r.in_packing),
      packed: Number(r.packed),
      shipped: Number(r.shipped),
      delivered: Number(r.delivered),
      cancelled: Number(r.cancelled),
      returned: Number(r.returned),
    };
  }

  // ── Inventory Summary ─────────────────────────────────────────────────────────

  async getInventorySummary(tenantId: string, warehouseId: string): Promise<InventorySummaryDto> {
    const rows = await this.dataSource.query(
      `
      SELECT
        COUNT(*)                                                     AS total_skus,
        COALESCE(SUM(qty), 0)                                        AS total_units,
        COUNT(*) FILTER (WHERE qty <> 0 AND qty <= min_stock AND min_stock > 0) AS low_stock_count,
        COUNT(*) FILTER (WHERE qty = 0)                     AS out_of_stock_count,
        COALESCE(SUM(reserved), 0)                                   AS reserved_units,
        COALESCE(SUM(expired), 0)                                    AS expired_units
      FROM (
        SELECT ii.product_id, SUM(ii.quantity) AS qty, MAX(p.min_stock_level) AS min_stock,
               SUM(ii.reserved_quantity) AS reserved,
               SUM(ii.quantity) FILTER (WHERE ii.expiry_date < ${LOCAL_TODAY}) AS expired
        FROM inventory_items ii
        JOIN products p ON p.id = ii.product_id AND p.tenant_id = $1
        WHERE ii.tenant_id = $1 AND ii.warehouse_id = $2
        GROUP BY ii.product_id
      ) sku
      `,
      [tenantId, warehouseId],
    );

    const r = rows[0];
    return {
      totalSkus: Number(r.total_skus),
      totalUnits: Number(r.total_units),
      lowStockCount: Number(r.low_stock_count),
      outOfStockCount: Number(r.out_of_stock_count),
      reservedUnits: Number(r.reserved_units),
      availableUnits: Number(r.total_units) - Number(r.reserved_units),
      expiredUnits: Number(r.expired_units),
    };
  }

  // ── Tasks Summary ─────────────────────────────────────────────────────────────

  async getTasksSummary(tenantId: string, warehouseId: string): Promise<TasksSummaryDto> {
    const rows = await this.dataSource.query(
      `
      SELECT
        COUNT(*)                                                    AS today_total,
        COUNT(*) FILTER (WHERE status = 'PENDING')                  AS pending,
        COUNT(*) FILTER (WHERE status = 'ASSIGNED')                 AS assigned,
        COUNT(*) FILTER (WHERE status = 'IN_PROGRESS')              AS in_progress,
        COUNT(*) FILTER (WHERE status = 'COMPLETED')                AS completed,
        COUNT(*) FILTER (WHERE status = 'FAILED')                   AS failed,
        COUNT(*) FILTER (WHERE status = 'CANCELLED')                AS cancelled
      FROM tasks
      WHERE tenant_id = $1
        AND warehouse_id = $2
        AND created_at >= ${instantOf(`${LOCAL_TODAY}::timestamp`)}
      `,
      [tenantId, warehouseId],
    );

    const r = rows[0];
    return {
      todayTotal: Number(r.today_total),
      pending: Number(r.pending),
      assigned: Number(r.assigned),
      inProgress: Number(r.in_progress),
      completed: Number(r.completed),
      failed: Number(r.failed),
      cancelled: Number(r.cancelled),
    };
  }

  // ── Warehouse Utilization ─────────────────────────────────────────────────────

  async getWarehouseUtilization(
    tenantId: string,
    warehouseId: string,
  ): Promise<WarehouseUtilizationDto> {
    const rows = await this.dataSource.query(CELL_USE, [tenantId, warehouseId]);

    const r = rows[0];
    return {
      totalCells: Number(r.total_cells),
      occupiedCells: Number(r.occupied_cells),
      utilizationPct: Number(r.utilization_pct ?? 0),
    };
  }

  // ── Performance ───────────────────────────────────────────────────────────────

  /** Warehouse KPIs and what the three optimization modules delivered in the last 30 days. */
  getPerformance(tenantId: string, warehouseId: string): Promise<PerformanceDto> {
    return this.shared(`performance|${tenantId}|${warehouseId}`, () =>
      this.loadPerformance(tenantId, warehouseId),
    );
  }

  private async loadPerformance(tenantId: string, warehouseId: string): Promise<PerformanceDto> {
    const params = [tenantId, warehouseId];
    const [[orders], groups, [accuracy], [stock], [staff]] = await Promise.all([
      this.dataSource.query(
        `
        SELECT COUNT(*) FILTER (WHERE shipped_at >= NOW() - INTERVAL '24 hours') AS day,
               COUNT(*) AS month,
               AVG(EXTRACT(EPOCH FROM shipped_at - confirmed_at) / 3600) AS avg_hours,
               PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM shipped_at - confirmed_at) / 3600)
                 AS hours
        FROM orders
        WHERE tenant_id = $1 AND warehouse_id = $2 AND type = 'OUTBOUND'
          AND shipped_at >= NOW() - INTERVAL '30 days'
        `,
        params,
      ),
      // A failed task has no completed_at: its last change is the failure. Two branches, one index each
      // (migration 110): with an OR the whole history of tasks was read.
      this.dataSource.query(
        `
        SELECT type,
               COUNT(*) FILTER (WHERE status IN ('PENDING','ASSIGNED','IN_PROGRESS')) AS open,
               COUNT(*) FILTER (WHERE status = 'COMPLETED') AS completed,
               COUNT(*) FILTER (WHERE status = 'FAILED') AS failed,
               AVG(minutes) FILTER (WHERE status = 'COMPLETED') AS minutes,
               PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY minutes) FILTER (WHERE status = 'COMPLETED') AS median,
               ${onTimePct('recent')} AS on_time,
               SUM((metadata->>'savedTravelM')::numeric) FILTER (WHERE status = 'COMPLETED') AS saved,
               AVG((metadata->'loadingPlan'->>'volumePct')::numeric) FILTER (WHERE status = 'COMPLETED') AS volume
        FROM (
          SELECT type, status, completed_at, due_at, metadata, ${taskMinutes('t')} AS minutes FROM tasks t
          WHERE tenant_id = $1 AND warehouse_id = $2 AND completed_at >= NOW() - INTERVAL '30 days'
          UNION ALL
          SELECT type, status, completed_at, due_at, metadata, NULL FROM tasks
          WHERE tenant_id = $1 AND warehouse_id = $2 AND completed_at IS NULL
            AND (status IN ('PENDING','ASSIGNED','IN_PROGRESS') OR updated_at >= NOW() - INTERVAL '30 days')
        ) recent
        WHERE type IN ('PICK','REPLENISH','LOAD')
           OR (type = 'TRANSFER' AND metadata->>'source' = 'dynamic-slotting')
        GROUP BY type
        `,
        params,
      ),
      this.dataSource.query(pickAccuracy(MONTH_AGO, 'NOW()'), params),
      this.dataSource.query(stockTurnover(MONTH_AGO, 'NOW()'), params),
      this.dataSource.query(staffLoad(MONTH_AGO, 'NOW()'), params),
    ]);
    const number = (value: unknown): number | null => (value == null ? null : Number(value));
    const round = (value: unknown): number | null =>
      value == null ? null : Math.round(Number(value) * 10) / 10;
    const row = (type: string): Record<string, unknown> =>
      groups.find((g: { type: string }) => g.type === type) ?? {};
    const moduleTasks = (type: string) => ({
      open: Number(row(type).open ?? 0),
      completed: Number(row(type).completed ?? 0),
      avgMinutes: round(row(type).minutes),
      medianMinutes: round(row(type).median),
    });
    const picksCompleted = Number(row('PICK').completed ?? 0);
    const picksFailed = Number(row('PICK').failed ?? 0);
    const picks = picksCompleted + picksFailed;
    return {
      warehouseId,
      pickAccuracyPct: number(accuracy.pct),
      pickedLines: Number(accuracy.lines),
      wrongLines: Number(accuracy.wrong),
      pickTaskSuccessPct: picks > 0 ? round((picksCompleted / picks) * 100) : null,
      picksCompleted,
      picksFailed,
      shippedDay: Number(orders.day),
      shippedMonth: Number(orders.month),
      avgOrderHours: round(orders.avg_hours),
      medianOrderHours: round(orders.hours),
      stockTurnover: number(stock.turnover),
      staffLoadPct: number(staff.pct),
      replenishment: { ...moduleTasks('REPLENISH'), onTimePct: number(row('REPLENISH').on_time) },
      slotting: {
        ...moduleTasks('TRANSFER'),
        savedTravelM: Math.round(Number(row('TRANSFER').saved ?? 0)),
      },
      loading: { ...moduleTasks('LOAD'), avgVolumePct: round(row('LOAD').volume) },
    };
  }

  // ── Employee KPI ──────────────────────────────────────────────────────────────

  /**
   * Compute per-employee KPIs for a date range, by the rules of the employee card: a task counts on the day
   * it was finished, its time runs from the start of the work, and a few tasks say nothing about speed.
   *
   * @param tenantId  Tenant scope
   * @param userId    User to analyse
   * @param from      ISO instant (inclusive start), or a day of the organization
   * @param to        ISO instant (exclusive end — defaults to now), or a day of the organization, included
   * @param allowed   Warehouses the caller may read; null = all
   */
  async getEmployeeKpi(
    tenantId: string,
    userId: string,
    from: string,
    to?: string,
    allowed: string[] | null = null,
  ): Promise<EmployeeKpiDto> {
    const toDate = to ?? new Date().toISOString();
    // Date.parse alone lets «1» and 2026-02-30 through, and the database refuses them.
    const valid = (at: string) => isDay(at.slice(0, 10)) && !Number.isNaN(Date.parse(at));
    if (![from, toDate].every(valid)) {
      throw AppException.unprocessable('Укажите период датами, например 2026-12-01');
    }
    const start = isDay(from) ? instantOf('$3::date::timestamp') : '$3::timestamptz';
    const end = isDay(toDate) ? instantOf('($4::date + 1)::timestamp') : '$4::timestamptz';
    const finished = 'COALESCE(completed_at, updated_at)';

    const rows = await this.dataSource.query(
      `
      SELECT
        COUNT(*) FILTER (WHERE status = 'COMPLETED')            AS tasks_completed,
        COUNT(*) FILTER (WHERE status = 'FAILED')               AS tasks_failed,
        COUNT(minutes) FILTER (WHERE status = 'COMPLETED')      AS timed,
        AVG(minutes) FILTER (WHERE status = 'COMPLETED')        AS avg_completion_minutes,
        PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY minutes)
          FILTER (WHERE status = 'COMPLETED')                   AS median_minutes,

        -- Type breakdown (completed only)
        COUNT(*) FILTER (WHERE type = 'PICK'      AND status = 'COMPLETED') AS pick_count,
        COUNT(*) FILTER (WHERE type = 'PACK'      AND status = 'COMPLETED') AS pack_count,
        COUNT(*) FILTER (WHERE type = 'RECEIVE'   AND status = 'COMPLETED') AS receive_count,
        COUNT(*) FILTER (WHERE type = 'PUT_AWAY'  AND status = 'COMPLETED') AS put_away_count,
        COUNT(*) FILTER (WHERE type = 'TRANSFER'  AND status = 'COMPLETED') AS transfer_count,
        COUNT(*) FILTER (WHERE type = 'COUNT'     AND status = 'COMPLETED') AS count_count,
        COUNT(*) FILTER (WHERE type = 'INSPECT'   AND status = 'COMPLETED') AS inspect_count,
        COUNT(*) FILTER (WHERE type = 'REPLENISH' AND status = 'COMPLETED') AS replenish_count,
        COUNT(*) FILTER (WHERE type = 'LOAD'      AND status = 'COMPLETED') AS load_count
      FROM (SELECT t.*, ${taskMinutes('t')} AS minutes FROM tasks t) own
      WHERE tenant_id    = $1
        AND assigned_to  = $2
        AND status IN ('COMPLETED', 'FAILED')
        AND ${finished} >= ${start}
        AND ${finished}  < ${end}
        AND ($5::uuid[] IS NULL OR warehouse_id = ANY($5::uuid[]))
      `,
      [tenantId, userId, from, toDate, allowed],
    );

    const r = rows[0];
    const completed = Number(r.tasks_completed);
    const failed = Number(r.tasks_failed);
    const total = completed + failed;
    const minutes = (value: string | null): number | null =>
      Number(r.timed) >= MIN_TIMED_TASKS ? Math.round(Number(value) * 10) / 10 : null;

    const byType: TaskTypeBreakdownDto = {
      PICK: Number(r.pick_count) || undefined,
      PACK: Number(r.pack_count) || undefined,
      RECEIVE: Number(r.receive_count) || undefined,
      PUT_AWAY: Number(r.put_away_count) || undefined,
      TRANSFER: Number(r.transfer_count) || undefined,
      COUNT: Number(r.count_count) || undefined,
      INSPECT: Number(r.inspect_count) || undefined,
      REPLENISH: Number(r.replenish_count) || undefined,
      LOAD: Number(r.load_count) || undefined,
    };

    // Strip undefined entries
    (Object.keys(byType) as (keyof TaskTypeBreakdownDto)[]).forEach((k) => {
      if (byType[k] === undefined) delete byType[k];
    });

    return {
      userId,
      from,
      to: toDate,
      tasksCompleted: completed,
      tasksFailed: failed,
      avgCompletionMinutes: minutes(r.avg_completion_minutes),
      medianCompletionMinutes: minutes(r.median_minutes),
      accuracyRate: total > 0 ? Math.round((completed / total) * 10000) / 100 : null,
      byType,
    };
  }
}
