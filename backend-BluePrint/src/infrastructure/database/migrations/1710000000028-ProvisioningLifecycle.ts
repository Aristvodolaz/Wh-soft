import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Forward-only, additive. Follows 027, which was never applied to a shared database, so its fixes
 * belong in a new migration rather than an edit of 027.
 * - subscription_status gains PENDING: a created, unactivated organisation holds no trial and gets no
 *   operational access. Previously the creation path wrote ACTIVE.
 * - provisioning_fingerprint: canonical hash of the request, for idempotency comparison.
 */
export class ProvisioningLifecycle1710000000028 implements MigrationInterface {
  name = 'ProvisioningLifecycle1710000000028';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "provisioning_fingerprint" CHAR(64) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "tenants" DROP CONSTRAINT IF EXISTS "chk_tenants_subscription_status"`,
    );
    await queryRunner.query(`
      ALTER TABLE "tenants" ADD CONSTRAINT "chk_tenants_subscription_status" CHECK ("subscription_status" IN (
        'PENDING', 'TRIAL', 'ACTIVE', 'EXPIRED', 'READ_ONLY', 'SUSPENDED', 'CANCELLED'))
    `);
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally empty: forward-only.
  }
}
