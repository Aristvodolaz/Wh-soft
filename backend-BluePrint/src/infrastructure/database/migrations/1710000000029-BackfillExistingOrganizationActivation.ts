import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Forward-only. Organisations that existed before administrator-controlled provisioning are live
 * customers. They have no provisioning_key, so they are marked activated at their creation time.
 * They keep their existing subscription status and receive no new trial.
 */
export class BackfillExistingOrganizationActivation1710000000029 implements MigrationInterface {
  name = 'BackfillExistingOrganizationActivation1710000000029';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "tenants" SET "activated_at" = "created_at" WHERE "activated_at" IS NULL AND "provisioning_key" IS NULL`,
    );
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally empty: forward-only.
  }
}
