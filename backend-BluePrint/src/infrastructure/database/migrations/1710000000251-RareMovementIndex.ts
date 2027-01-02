import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The journal filtered by a rare type read every movement of the warehouse: with row-level security a comparison of
 * an enum is not checked inside an index. A partial index holds only these rows; its order is that of `limitToListPage`.
 */
export class RareMovementIndex1710000000251 implements MigrationInterface {
  name = 'RareMovementIndex1710000000251';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX "idx_movements_rare_page" ON "inventory_movements"
         ("tenant_id", "warehouse_id", (date_trunc('milliseconds', "created_at" AT TIME ZONE 'UTC')) DESC, "id" DESC, "created_at")
       WHERE "status" = 'COMPLETED' AND "type" IN ('ADJUSTMENT', 'RETURN', 'DAMAGED')`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "idx_movements_rare_page"`);
  }
}
