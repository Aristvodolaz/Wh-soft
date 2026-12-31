import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  TENANT_COMPOSITE_FKS,
  TENANT_LINK_CHECKS,
  TENANT_PARENT_UNIQUES,
} from '../../../shared/tenant/tenant-links';

export class TenantCompositeForeignKeys1710000000015 implements MigrationInterface {
  name = 'TenantCompositeForeignKeys1710000000015';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const check of TENANT_LINK_CHECKS) {
      const [row] = await queryRunner.query(check.sql);
      const count = Number(row?.n ?? 0);
      if (count > 0) {
        throw new Error(
          `Refusing tenant composite keys: ${count} inconsistent ${check.name} row(s). Fix them manually. This migration does not delete data.`,
        );
      }
    }
    for (const sql of [...TENANT_PARENT_UNIQUES, ...TENANT_COMPOSITE_FKS]) {
      await queryRunner.query(sql);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    const names = [
      'fk_tasks_to_cell_tenant',
      'fk_tasks_from_cell_tenant',
      'fk_tasks_product_tenant',
      'fk_tasks_order_tenant',
      'fk_tasks_assignee_tenant',
      'fk_tasks_warehouse_tenant',
      'fk_order_items_product_tenant',
      'fk_order_items_order_tenant',
      'fk_orders_warehouse_tenant',
      'fk_inventory_items_cell_tenant',
      'fk_inventory_items_product_tenant',
      'fk_inventory_items_warehouse_tenant',
      'fk_cells_zone_tenant',
      'fk_cells_warehouse_tenant',
      'fk_zones_warehouse_tenant',
      'uq_users_tenant_id',
      'uq_inventory_items_tenant_id',
      'uq_orders_tenant_id',
      'uq_products_tenant_id',
      'uq_cells_tenant_id',
      'uq_zones_tenant_id',
      'uq_warehouses_tenant_id',
    ];
    for (const name of names) {
      await queryRunner.query(`ALTER TABLE IF EXISTS tasks DROP CONSTRAINT IF EXISTS "${name}"`);
      await queryRunner.query(
        `ALTER TABLE IF EXISTS order_items DROP CONSTRAINT IF EXISTS "${name}"`,
      );
      await queryRunner.query(`ALTER TABLE IF EXISTS orders DROP CONSTRAINT IF EXISTS "${name}"`);
      await queryRunner.query(
        `ALTER TABLE IF EXISTS inventory_items DROP CONSTRAINT IF EXISTS "${name}"`,
      );
      await queryRunner.query(`ALTER TABLE IF EXISTS cells DROP CONSTRAINT IF EXISTS "${name}"`);
      await queryRunner.query(`ALTER TABLE IF EXISTS zones DROP CONSTRAINT IF EXISTS "${name}"`);
      await queryRunner.query(`ALTER TABLE IF EXISTS products DROP CONSTRAINT IF EXISTS "${name}"`);
      await queryRunner.query(`ALTER TABLE IF EXISTS users DROP CONSTRAINT IF EXISTS "${name}"`);
      await queryRunner.query(
        `ALTER TABLE IF EXISTS warehouses DROP CONSTRAINT IF EXISTS "${name}"`,
      );
    }
  }
}
