import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Adds optional per-user read-only flag and warehouse read ACL to `users`.
 * NULL preserves legacy behavior (role-based writes, tenant-wide reads).
 * Empty array `[]` on `read_warehouse_ids` explicitly denies all warehouses.
 */
export class UserWarehouseReadAcl1710000000033 implements MigrationInterface {
  name = 'UserWarehouseReadAcl1710000000033';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "can_write" boolean NULL DEFAULT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "read_warehouse_ids" uuid[] NULL DEFAULT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "read_warehouse_ids"`);
    await queryRunner.query(`ALTER TABLE "users" DROP COLUMN IF EXISTS "can_write"`);
  }
}
