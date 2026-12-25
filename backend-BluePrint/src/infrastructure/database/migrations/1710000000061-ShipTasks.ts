import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * SHIP task type (a fully picked order waits for shipment) and the lookup of open tasks by stock row.
 * Additive. down() drops only the index: PostgreSQL cannot remove an enum value.
 */
export class ShipTasks1710000000061 implements MigrationInterface {
  name = 'ShipTasks1710000000061';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TYPE "public"."task_type_enum" ADD VALUE IF NOT EXISTS 'SHIP'`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_tasks_open_item" ON "tasks" ("tenant_id", (metadata->>'inventoryItemId'))
       WHERE "status" IN ('PENDING','ASSIGNED','IN_PROGRESS')`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_tasks_open_item"`);
  }
}
