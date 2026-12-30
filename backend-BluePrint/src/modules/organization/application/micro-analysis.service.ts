import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { classifyDemand, AnalysisResult, ANALYSIS_WEEKS, ProductDemand } from '../domain/abc-xyz';
import { Capability } from '../domain/capability.model';
import { OrganizationService } from './organization.service';
import { instantOf, localTime } from '../../../shared/database/local-day';

@Injectable()
export class MicroAnalysisService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly organization: OrganizationService,
  ) {}

  /** ABC/XYZ over the last ANALYSIS_WEEKS calendar weeks (Monday start), completed outbound movements only. */
  async abcXyz(tenantId: string, allowed: string[] | null = null): Promise<AnalysisResult> {
    await this.organization.assertCapability(tenantId, Capability.INVENTORY_VIEW);
    const rows: { productId: string; name: string; sku: string; wk: number; qty: number }[] =
      await this.dataSource.query(
        `SELECT m.product_id AS "productId", p.name, p.sku,
              FLOOR(EXTRACT(EPOCH FROM (date_trunc('week', ${localTime('now()')}) - date_trunc('week', ${localTime('m.created_at')}))) / 604800)::int AS wk,
              SUM(m.quantity)::int AS qty
         FROM inventory_movements m
         JOIN products p ON p.id = m.product_id AND p.tenant_id = m.tenant_id
        WHERE m.tenant_id = $1 AND m.type = 'OUTBOUND' AND m.status = 'COMPLETED'
          AND m.created_at >= ${instantOf(`date_trunc('week', ${localTime('now()')}) - ($2::int * interval '1 week')`)}
          AND ($3::uuid[] IS NULL OR m.warehouse_id = ANY($3::uuid[]))
        GROUP BY m.product_id, p.name, p.sku, 4`,
        [tenantId, ANALYSIS_WEEKS - 1, allowed],
      );

    const byProduct = new Map<string, ProductDemand>();
    for (const r of rows) {
      if (r.wk < 0 || r.wk >= ANALYSIS_WEEKS) continue;
      let entry = byProduct.get(r.productId);
      if (!entry) {
        entry = {
          productId: r.productId,
          name: r.name,
          sku: r.sku,
          weekly: Array(ANALYSIS_WEEKS).fill(0),
        };
        byProduct.set(r.productId, entry);
      }
      entry.weekly[r.wk] += r.qty;
    }
    return classifyDemand([...byProduct.values()]);
  }
}
