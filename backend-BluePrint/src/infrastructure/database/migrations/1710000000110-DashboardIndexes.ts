import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Dashboard and KPI ranges read only their period, not the whole history of the warehouse.
 * Plain columns on purpose: under row-level security PostgreSQL uses an index only for conditions made of
 * leakproof functions, and COALESCE, date_trunc or an enum comparison is not one.
 * Additive; down() drops only these indexes.
 */
const INDEXES: Array<[name: string, target: string]> = [
  // INCLUDE: the order counters of the dashboard are answered from the index alone.
  [
    'idx_orders_warehouse_created',
    `"orders" ("tenant_id", "warehouse_id", "created_at") INCLUDE ("status")`,
  ],
  [
    'idx_tasks_warehouse_completed',
    `"tasks" ("tenant_id", "warehouse_id", "completed_at") WHERE "completed_at" IS NOT NULL`,
  ],
  [
    'idx_tasks_warehouse_unfinished',
    `"tasks" ("tenant_id", "warehouse_id") WHERE "completed_at" IS NULL`,
  ],
];

export class DashboardIndexes1710000000110 implements MigrationInterface {
  name = 'DashboardIndexes1710000000110';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [name, target] of INDEXES) {
      await queryRunner.query(`CREATE INDEX IF NOT EXISTS "${name}" ON ${target}`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [name] of INDEXES) await queryRunner.query(`DROP INDEX IF EXISTS "${name}"`);
  }
}
