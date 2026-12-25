import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Forward-only, additive. Adds organisation profile columns to `tenants`.
 * Defaults keep every existing organisation on WMS, the profile with every capability, so no
 * existing customer loses a feature. Existing rows get subscription_status ACTIVE and no trial.
 * subscriptionPlan reuses the existing `plan` column. Policy: MIGRATION_POLICY (pending, another agent).
 */
export class OrganizationProfileColumns1710000000026 implements MigrationInterface {
  name = 'OrganizationProfileColumns1710000000026';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "tenants"
        ADD COLUMN IF NOT EXISTS "operational_profile" VARCHAR(16) NOT NULL DEFAULT 'WMS',
        ADD COLUMN IF NOT EXISTS "industry_profile" VARCHAR(32) NOT NULL DEFAULT 'GENERAL',
        ADD COLUMN IF NOT EXISTS "subscription_status" VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
        ADD COLUMN IF NOT EXISTS "trial_started_at" TIMESTAMPTZ NULL,
        ADD COLUMN IF NOT EXISTS "trial_ends_at" TIMESTAMPTZ NULL,
        ADD COLUMN IF NOT EXISTS "enabled_capabilities" JSONB NOT NULL DEFAULT '[]'
    `);

    await this.addCheck(
      queryRunner,
      'chk_tenants_operational_profile',
      `"operational_profile" IN ('MICRO', 'BUSINESS', 'WMS')`,
    );
    await this.addCheck(
      queryRunner,
      'chk_tenants_industry_profile',
      `"industry_profile" IN ('GENERAL')`,
    );
    await this.addCheck(
      queryRunner,
      'chk_tenants_subscription_status',
      `"subscription_status" IN ('TRIAL', 'ACTIVE', 'EXPIRED', 'READ_ONLY', 'SUSPENDED', 'CANCELLED')`,
    );
    await this.addCheck(
      queryRunner,
      'chk_tenants_trial_window',
      `"trial_ends_at" IS NULL OR ("trial_started_at" IS NOT NULL AND "trial_ends_at" > "trial_started_at")`,
    );
    await this.addCheck(
      queryRunner,
      'chk_tenants_enabled_capabilities_array',
      `jsonb_typeof("enabled_capabilities") = 'array'`,
    );
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally empty: forward-only. Dropping these columns would lose trial and profile state.
  }

  private async addCheck(
    queryRunner: QueryRunner,
    name: string,
    expression: string,
  ): Promise<void> {
    const [existing] = await queryRunner.query(
      `SELECT 1 AS found FROM pg_constraint WHERE conname = $1`,
      [name],
    );
    if (!existing) {
      await queryRunner.query(
        `ALTER TABLE "tenants" ADD CONSTRAINT "${name}" CHECK (${expression})`,
      );
    }
  }
}
