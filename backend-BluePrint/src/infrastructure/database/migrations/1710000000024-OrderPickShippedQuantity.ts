import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Forward-only, additive. Partial shipment needs to know how much of each pick has already been
 * shipped, so that a later ship deducts only the remainder. order_picks had no such marker.
 *
 * Backfill: orders that already have an order_shipments row were shipped in full by the previous
 * one-shot ship, so every pick of those orders is marked fully shipped. down() is empty.
 */
export class OrderPickShippedQuantity1710000000024 implements MigrationInterface {
  name = 'OrderPickShippedQuantity1710000000024';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "order_picks" ADD COLUMN IF NOT EXISTS "shipped_quantity" INTEGER NOT NULL DEFAULT 0`,
    );
    const [existing] = await queryRunner.query(
      `SELECT 1 AS found FROM pg_constraint WHERE conname = 'chk_order_picks_shipped'`,
    );
    if (!existing) {
      await queryRunner.query(`
        ALTER TABLE "order_picks" ADD CONSTRAINT "chk_order_picks_shipped"
        CHECK ("shipped_quantity" >= 0 AND "shipped_quantity" <= "quantity")
      `);
    }
    await queryRunner.query(`
      UPDATE "order_picks" p SET "shipped_quantity" = p."quantity"
      WHERE p."shipped_quantity" = 0
        AND EXISTS (
          SELECT 1 FROM "order_shipments" s
          WHERE s."tenant_id" = p."tenant_id" AND s."order_id" = p."order_id"
        )
    `);
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally empty: forward-only. Dropping the column would lose partial-ship state.
  }
}
