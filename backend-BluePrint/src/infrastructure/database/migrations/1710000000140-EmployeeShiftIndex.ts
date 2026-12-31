import { MigrationInterface, QueryRunner } from 'typeorm';

/** The personal norm looks up the shift of every finished task; without an index each lookup reads the whole table. */
export class EmployeeShiftIndex1710000000140 implements MigrationInterface {
  name = 'EmployeeShiftIndex1710000000140';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_employee_shifts_user" ON "employee_shifts" ("tenant_id", "user_id", "starts_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_employee_shifts_user"`);
  }
}
