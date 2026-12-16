import { MigrationInterface, QueryRunner } from 'typeorm';

/** Body hash and lease for the sync ledger. Not applied to the developer database by this change. */
export class SyncOperationBodyHash1710000000019 implements MigrationInterface {
  name = 'SyncOperationBodyHash1710000000019';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sync_operations" ADD "body_hash" character varying(64)`);
    await queryRunner.query(
      `ALTER TABLE "sync_operations" ADD "lease_until" TIMESTAMP WITH TIME ZONE`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "sync_operations" DROP COLUMN "lease_until"`);
    await queryRunner.query(`ALTER TABLE "sync_operations" DROP COLUMN "body_hash"`);
  }
}
