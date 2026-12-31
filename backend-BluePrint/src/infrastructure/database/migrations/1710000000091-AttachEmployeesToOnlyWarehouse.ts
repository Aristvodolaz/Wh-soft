import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Employees of the versions before `employee_warehouses` belong to no warehouse, so a manager cannot give them
 * a task. Where the organisation has one active warehouse there is nothing to choose, they are attached to it.
 * With several warehouses the manager decides (owner's decision of 2026-12-30). Access rights do not change.
 */
export class AttachEmployeesToOnlyWarehouse1710000000091 implements MigrationInterface {
  name = 'AttachEmployeesToOnlyWarehouse1710000000091';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO employee_warehouses (tenant_id, user_id, warehouse_id)
      SELECT u.tenant_id, u.id, w.id
        FROM users u
        JOIN warehouses w ON w.tenant_id = u.tenant_id AND w.is_active
       WHERE u.is_active
         AND (u.read_warehouse_ids IS NULL OR w.id = ANY(u.read_warehouse_ids))
         AND NOT EXISTS (SELECT 1 FROM warehouses o WHERE o.tenant_id = w.tenant_id AND o.is_active AND o.id <> w.id)
         AND NOT EXISTS (SELECT 1 FROM employee_warehouses e WHERE e.tenant_id = u.tenant_id AND e.user_id = u.id)
      ON CONFLICT DO NOTHING`);
  }

  public async down(): Promise<void> {
    // The rows look the same as those a manager added, so they stay.
  }
}
