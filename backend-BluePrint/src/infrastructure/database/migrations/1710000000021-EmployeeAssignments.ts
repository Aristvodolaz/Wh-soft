import { MigrationInterface, QueryRunner } from 'typeorm';

/** Warehouse membership, shifts, and the admin action log. Not applied to the developer database by this change. */
export class EmployeeAssignments1710000000021 implements MigrationInterface {
  name = 'EmployeeAssignments1710000000021';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "employee_warehouses" (
        "tenant_id"    UUID NOT NULL,
        "user_id"      UUID NOT NULL,
        "warehouse_id" UUID NOT NULL,
        CONSTRAINT "pk_employee_warehouses" PRIMARY KEY ("tenant_id", "user_id", "warehouse_id"),
        CONSTRAINT "fk_employee_warehouses_user" FOREIGN KEY ("user_id")
          REFERENCES "users" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "employee_shifts" (
        "id"           UUID NOT NULL DEFAULT gen_random_uuid(),
        "tenant_id"    UUID NOT NULL,
        "user_id"      UUID NOT NULL,
        "warehouse_id" UUID NOT NULL,
        "starts_at"    TIMESTAMPTZ NOT NULL,
        "ends_at"      TIMESTAMPTZ NOT NULL,
        CONSTRAINT "pk_employee_shifts" PRIMARY KEY ("id"),
        CONSTRAINT "fk_employee_shifts_user" FOREIGN KEY ("user_id")
          REFERENCES "users" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE TABLE "admin_actions" (
        "id"         UUID NOT NULL DEFAULT gen_random_uuid(),
        "tenant_id"  UUID NOT NULL,
        "actor_id"   UUID NOT NULL,
        "action"     VARCHAR(40) NOT NULL,
        "target_id"  UUID NOT NULL,
        "detail"     JSONB,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_admin_actions" PRIMARY KEY ("id")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "admin_actions"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_shifts"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "employee_warehouses"`);
  }
}
