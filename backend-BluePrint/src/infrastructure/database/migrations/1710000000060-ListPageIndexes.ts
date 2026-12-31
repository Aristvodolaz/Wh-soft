import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Indexes in the exact sort order of `limitToListPage` (list-page.sql.ts): without them every list
 * request sorted the whole table. The expression must stay equal to `at` in that file.
 * Additive; down() drops only these indexes.
 */
const AT = `(date_trunc('milliseconds', "created_at" AT TIME ZONE 'UTC')) DESC, "id" DESC`;
const INDEXES: Array<[name: string, target: string]> = [
  ['idx_orders_list_page', `"orders" ("tenant_id", "warehouse_id", ${AT})`],
  ['idx_tasks_list_page', `"tasks" ("tenant_id", "warehouse_id", ${AT})`],
  ['idx_inventory_items_list_page', `"inventory_items" ("tenant_id", "warehouse_id", ${AT})`],
  ['idx_products_list_page', `"products" ("tenant_id", ${AT}) WHERE "is_active"`],
  [
    'idx_movements_list_page',
    `"inventory_movements" ("tenant_id", "warehouse_id", ${AT}) WHERE "status" = 'COMPLETED'`,
  ],
  // Dashboard and KPI ranges: tasks of the day, orders shipped in a period.
  ['idx_tasks_warehouse_created', `"tasks" ("tenant_id", "warehouse_id", "created_at")`],
  [
    'idx_orders_warehouse_shipped',
    `"orders" ("tenant_id", "warehouse_id", "shipped_at") WHERE "shipped_at" IS NOT NULL`,
  ],
];

export class ListPageIndexes1710000000060 implements MigrationInterface {
  name = 'ListPageIndexes1710000000060';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [name, target] of INDEXES) {
      await queryRunner.query(`CREATE INDEX IF NOT EXISTS "${name}" ON ${target}`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [name] of INDEXES) await queryRunner.query(`DROP INDEX IF EXISTS "${name}"`);
  }
}
