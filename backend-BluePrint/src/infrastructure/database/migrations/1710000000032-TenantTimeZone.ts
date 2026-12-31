import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Forward-only. The organisation's IANA zone, set at activation, so later calendar-month trial
 * extensions use the same zone as the original three-month trial. Existing rows default to UTC.
 */
export class TenantTimeZone1710000000032 implements MigrationInterface {
  name = 'TenantTimeZone1710000000032';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "time_zone" VARCHAR(64) NOT NULL DEFAULT 'UTC'`,
    );
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally empty: forward-only.
  }
}
