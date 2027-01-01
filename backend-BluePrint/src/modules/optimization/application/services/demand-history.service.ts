import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import {
  cleanDemand,
  decodeCsv,
  DemandPoint,
  LineError,
  parseDemandCsv,
} from '../../domain/forecasting/demand-history';
import { LOCAL_TODAY, SELECT_TODAY } from '../../../../shared/database/local-day';

export interface DemandHistorySummary {
  rows: number;
  products: number;
  from: string | null;
  to: string | null;
}

export interface DemandImportReport extends DemandHistorySummary {
  saved: boolean;
  errorCount: number;
  errors: LineError[];
  outlierCount: number;
  outliers: Array<{ sku: string; day: string; quantity: number; replacedBy: number }>;
  gapDays: string[];
}

const SHOWN = 50;
const CHUNK = 10_000;

@Injectable()
export class DemandHistoryService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly scope: CommandScopeService,
  ) {}

  async summary(tenantId: string, warehouseId: string): Promise<DemandHistorySummary> {
    const [row] = await this.dataSource.query(
      `SELECT COUNT(*)::int AS rows, COUNT(DISTINCT product_id)::int AS products,
              to_char(MIN(day), 'YYYY-MM-DD') AS "from", to_char(MAX(day), 'YYYY-MM-DD') AS "to"
       FROM demand_history WHERE tenant_id = $1 AND warehouse_id = $2`,
      [tenantId, warehouseId],
    );
    return row;
  }

  /**
   * Checks a CSV and, unless it is a dry run, stores the good lines. Lines of one product and day add up;
   * loading a day again replaces it, so the same file can be sent twice.
   */
  async importCsv(
    tenantId: string,
    warehouseId: string,
    file: Uint8Array,
    dryRun: boolean,
  ): Promise<DemandImportReport> {
    await this.scope.assertCommand({ tenantId, warehouseId });
    const [{ today }] = await this.dataSource.query(SELECT_TODAY, [tenantId]);
    let parsed: ReturnType<typeof parseDemandCsv>;
    try {
      parsed = parseDemandCsv(decodeCsv(file), today);
    } catch (error) {
      throw AppException.unprocessable((error as Error).message);
    }

    // The sales of every warehouse in the file would be added up and stored for the chosen one.
    const warehouses = new Set(parsed.rows.map((r) => r.warehouse ?? ''));
    if (warehouses.size > 1)
      throw AppException.unprocessable(
        'В файле продажи нескольких складов. Загрузите отдельный файл для каждого склада',
      );

    const known: Array<{ id: string; sku: string }> = await this.dataSource.query(
      `SELECT id, sku FROM products WHERE tenant_id = $1 AND sku = ANY($2::text[])`,
      [tenantId, [...new Set(parsed.rows.map((r) => r.sku))]],
    );
    const idBySku = new Map(known.map((p) => [p.sku, p.id]));
    const skuById = new Map(known.map((p) => [p.id, p.sku]));

    const errors = [...parsed.errors];
    const totals = new Map<string, DemandPoint>();
    for (const row of parsed.rows) {
      const productId = idBySku.get(row.sku);
      if (!productId) {
        errors.push({ line: row.line, message: `Артикул не найден: ${row.sku.slice(0, 40)}` });
        continue;
      }
      const key = `${productId}|${row.day}`;
      const point = totals.get(key);
      if (point) point.qty += row.qty;
      else totals.set(key, { productId, day: row.day, qty: row.qty });
    }
    errors.sort((a, b) => a.line - b.line);
    const points = [...totals.values()];

    const saved = !dryRun && points.length > 0;
    if (saved) {
      await this.dataSource.transaction(async (manager) => {
        for (let i = 0; i < points.length; i += CHUNK) {
          const part = points.slice(i, i + CHUNK);
          await manager.query(
            `INSERT INTO demand_history (tenant_id, warehouse_id, product_id, day, quantity)
             SELECT $1, $2, * FROM unnest($3::uuid[], $4::date[], $5::numeric[])
             ON CONFLICT (tenant_id, warehouse_id, product_id, day)
             DO UPDATE SET quantity = EXCLUDED.quantity, imported_at = now()`,
            [
              tenantId,
              warehouseId,
              part.map((p) => p.productId),
              part.map((p) => p.day),
              part.map((p) => p.qty),
            ],
          );
        }
      });
    }

    const { outliers, gapDays } = cleanDemand(points);
    const days = points.map((p) => p.day).sort();
    return {
      saved,
      rows: points.length,
      products: new Set(points.map((p) => p.productId)).size,
      from: days[0] ?? null,
      to: days[days.length - 1] ?? null,
      errorCount: errors.length,
      errors: errors.slice(0, SHOWN),
      outlierCount: outliers.length,
      outliers: outliers.slice(0, SHOWN).map((o) => ({
        sku: skuById.get(o.productId) as string,
        day: o.day,
        quantity: o.qty,
        replacedBy: o.replacedBy,
      })),
      gapDays,
    };
  }

  /** Removes everything loaded for the warehouse. Movements recorded by the system are not touched. */
  async clear(tenantId: string, warehouseId: string): Promise<void> {
    await this.scope.assertCommand({ tenantId, warehouseId });
    await this.dataSource.query(
      `DELETE FROM demand_history WHERE tenant_id = $1 AND warehouse_id = $2`,
      [tenantId, warehouseId],
    );
  }

  /** Loaded demand as it is in the table; trainingDemand cleans it. */
  async load(tenantId: string, warehouseId: string, days: number): Promise<DemandPoint[]> {
    const rows: Array<{ productId: string; day: string; qty: string }> =
      await this.dataSource.query(
        `SELECT product_id AS "productId", to_char(day, 'YYYY-MM-DD') AS day, quantity AS qty
         FROM demand_history WHERE tenant_id = $1 AND warehouse_id = $2 AND day >= ${LOCAL_TODAY} - $3::int`,
        [tenantId, warehouseId, days],
      );
    return rows.map((r) => ({ ...r, qty: Number(r.qty) }));
  }
}
