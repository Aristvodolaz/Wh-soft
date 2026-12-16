import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Forward-only fix for migration 022.
 *
 * order_picks was linked to order_items by (tenant_id, order_item_id) only, so a pick could name
 * order A and a line of order B inside the same tenant. This adds a unique key that includes the
 * order, and a composite foreign key that requires the line to belong to the pick's order.
 *
 * Additive. Rows are only read by the constraint check; no data is changed. down() is empty.
 */
export class OrderPickLineBelongsToOrder1710000000023 implements MigrationInterface {
  name = 'OrderPickLineBelongsToOrder1710000000023';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_order_items_tenant_order_id" ON "order_items" ("tenant_id", "order_id", "id")`,
    );
    const [existing] = await queryRunner.query(
      `SELECT 1 AS found FROM pg_constraint WHERE conname = 'fk_order_picks_line_of_order'`,
    );
    if (!existing) {
      await queryRunner.query(`
        ALTER TABLE "order_picks" ADD CONSTRAINT "fk_order_picks_line_of_order"
        FOREIGN KEY ("tenant_id", "order_id", "order_item_id")
        REFERENCES "order_items" ("tenant_id", "order_id", "id")
      `);
    }
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally empty: forward-only. Removing the constraint would re-open the cross-order gap.
  }
}
