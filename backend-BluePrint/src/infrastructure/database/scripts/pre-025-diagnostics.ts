import { mkdirSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { OrderPickShipmentReconcile1710000000025 } from '../migrations/1710000000025-OrderPickShipmentReconcile';

/**
 * Read-only diagnostics to run BEFORE migration 025 (operator step, never called from a migration).
 *
 * 025 re-derives order_picks.shipped_quantity from order_shipments.deducted and keeps no record of the
 * value it replaces. This script finds the same orders 025 would touch (it reuses 025's
 * INCONSISTENT_ORDERS query), saves the current per-pick values and the value 025 would write into a
 * JSON report, and exits with code 2 when a case needs an operator decision:
 *   - shipped_more_than_picked: 025 refuses (deducted > picked) or shipped > picked;
 *   - missing_shipments_with_shipped: no order_shipments row but shipped > 0; 025 would set shipped to 0.
 * It runs in a READ ONLY transaction: it cannot write to order_picks, order_shipments or inventory.
 *
 * Usage (backend-BluePrint):
 *   DB_NAME=<db> node scripts/dev/run-with-env.cjs test -- npx ts-node -r tsconfig-paths/register \
 *     src/infrastructure/database/scripts/pre-025-diagnostics.ts [--out <file.json>]
 * Exit codes: 0 no decision needed, 2 operator decision required, 1 error.
 */

export type Query = (sql: string, params?: unknown[]) => Promise<any[]>;

export type Reason =
  | 'shipped_more_than_picked'
  | 'missing_shipments_with_shipped'
  | 'shipped_differs_from_deducted';

export interface PickRow {
  id: string;
  order_item_id: string;
  quantity: number;
  shipped_quantity: number;
  created_at: string;
  /** The value migration 025 would write (null when 025 refuses the order). */
  projected_025: number | null;
}

export interface OrderFinding {
  tenant_id: string;
  order_id: string;
  picked: number;
  shipped: number;
  deducted: number;
  shipment_rows: number;
  reason: Reason;
  critical: boolean;
  picks: PickRow[];
}

export interface Pre025Report {
  generated_at: string;
  database: string | null;
  migrations: { applied: number; has_024: boolean; has_025: boolean; has_030: boolean };
  /** When 025 is already applied the values below are post-025; the originals are gone. */
  note: string | null;
  summary: { inconsistent_orders: number; critical_orders: number; picks_025_would_change: number };
  orders: OrderFinding[];
}

const INCONSISTENT_ORDERS: string = (OrderPickShipmentReconcile1710000000025 as any)
  .INCONSISTENT_ORDERS;

export async function collectPre025Diagnostics(
  query: Query,
  now: Date = new Date(),
): Promise<Pre025Report> {
  const [db] = await query(`SELECT current_database() AS name`);
  const names: string[] = (
    await query(`SELECT name FROM typeorm_migrations`).catch(() => [] as Array<{ name: string }>)
  ).map((r: { name: string }) => r.name);
  const migrations = {
    applied: names.length,
    has_024: names.some((n) => n.endsWith('1710000000024')),
    has_025: names.some((n) => n.endsWith('1710000000025')),
    has_030: names.some((n) => n.endsWith('1710000000030')),
  };
  const [col] = await query(
    `SELECT 1 AS found FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'order_picks' AND column_name = 'shipped_quantity'`,
  );
  if (!col) {
    throw new Error(
      'order_picks.shipped_quantity does not exist: run migration 024 first, then this diagnostic.',
    );
  }

  const rows = await query(
    `${INCONSISTENT_ORDERS}
     SELECT b.tenant_id, b.order_id, b.picked::int AS picked, b.deducted::int AS deducted,
            COALESCE(k.shipped, 0)::int AS shipped,
            (SELECT COUNT(*) FROM order_shipments os
              WHERE os.tenant_id = b.tenant_id AND os.order_id = b.order_id)::int AS shipment_rows
     FROM bad b
     LEFT JOIN pk k ON k.tenant_id = b.tenant_id AND k.order_id = b.order_id
     ORDER BY b.tenant_id, b.order_id`,
  );

  const orders: OrderFinding[] = [];
  for (const r of rows) {
    const reason: Reason =
      r.deducted > r.picked || r.shipped > r.picked
        ? 'shipped_more_than_picked'
        : r.shipment_rows === 0 && r.shipped > 0
          ? 'missing_shipments_with_shipped'
          : 'shipped_differs_from_deducted';
    const refused = r.deducted > r.picked;
    // Same allocation as 025: deducted total spread over picks in (created_at, id) order.
    const picks = await query(
      `SELECT id, order_item_id, quantity, shipped_quantity, created_at,
              LEAST(quantity, GREATEST(0, $3::bigint - COALESCE(SUM(quantity) OVER (
                ORDER BY created_at, id ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)))::int AS projected
       FROM order_picks WHERE tenant_id = $1 AND order_id = $2
       ORDER BY created_at, id`,
      [r.tenant_id, r.order_id, r.deducted],
    );
    orders.push({
      tenant_id: r.tenant_id,
      order_id: r.order_id,
      picked: r.picked,
      shipped: r.shipped,
      deducted: r.deducted,
      shipment_rows: r.shipment_rows,
      reason,
      critical: reason !== 'shipped_differs_from_deducted',
      picks: picks.map((p: any) => ({
        id: p.id,
        order_item_id: p.order_item_id,
        quantity: p.quantity,
        shipped_quantity: p.shipped_quantity,
        created_at: new Date(p.created_at).toISOString(),
        projected_025: refused ? null : p.projected,
      })),
    });
  }

  return {
    generated_at: now.toISOString(),
    database: db?.name ?? null,
    migrations,
    note: migrations.has_025
      ? 'Migration 025 is already applied: values are post-025. Originals it replaced are recoverable only from a backup taken before 025 (see order_reconciliation_diagnostics for what 030 recorded).'
      : null,
    summary: {
      inconsistent_orders: orders.length,
      critical_orders: orders.filter((o) => o.critical).length,
      picks_025_would_change: orders.reduce(
        (n, o) =>
          n +
          o.picks.filter((p) => p.projected_025 !== null && p.projected_025 !== p.shipped_quantity)
            .length,
        0,
      ),
    },
    orders,
  };
}

export const exitCodeFor = (report: Pre025Report): number =>
  report.summary.critical_orders > 0 ? 2 : 0;

async function main(argv: string[]): Promise<number> {
  const i = argv.indexOf('--out');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out =
    i >= 0 && argv[i + 1]
      ? resolve(argv[i + 1])
      : resolve(
          __dirname,
          '../../../../../artifacts/pre-025',
          `${process.env.DB_NAME ?? 'db'}-${stamp}.json`,
        );

  const { AppDataSource } = await import('../data-source');
  await AppDataSource.initialize();
  const runner = AppDataSource.createQueryRunner();
  let report: Pre025Report;
  try {
    await runner.query('BEGIN TRANSACTION READ ONLY');
    try {
      report = await collectPre025Diagnostics((sql, params) => runner.query(sql, params));
    } finally {
      await runner.query('ROLLBACK');
    }
  } finally {
    await runner.release();
    await AppDataSource.destroy();
  }

  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(report, null, 2));
  const s = report.summary;
  console.log(
    `[pre-025] ${report.database}: ${s.inconsistent_orders} inconsistent order(s), ${s.critical_orders} critical, ` +
      `${s.picks_025_would_change} pick(s) 025 would change. Report: ${out}`,
  );
  if (report.note) console.log(`[pre-025] NOTE: ${report.note}`);
  const code = exitCodeFor(report);
  if (code === 2) {
    console.error(
      '[pre-025] OPERATOR DECISION REQUIRED: do not run migration 025 until every critical order in the report ' +
        'is resolved (restore missing shipments or confirm the shipped values). Take a backup first.',
    );
  }
  return code;
}

if (require.main === module) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error('[pre-025] failed:', error instanceof Error ? error.message : error);
      process.exit(1);
    },
  );
}
