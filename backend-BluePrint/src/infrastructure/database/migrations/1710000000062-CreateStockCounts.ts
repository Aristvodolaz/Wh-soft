import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Stock count sheets: what the system showed, what was counted, by whom, and the closing of the sheet.
 * A closed sheet keeps its discrepancies; the stock change itself is an ADJUSTMENT movement.
 * Requires the (tenant_id, id) uniques of migration 015. Additive.
 */
export class CreateStockCounts1710000000062 implements MigrationInterface {
  name = 'CreateStockCounts1710000000062';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "stock_counts" (
        "id"           UUID NOT NULL,
        "tenant_id"    UUID NOT NULL,
        "warehouse_id" UUID NOT NULL,
        "zone_id"      UUID NULL,
        "status"       VARCHAR(20) NOT NULL DEFAULT 'OPEN',
        "created_by"   UUID NOT NULL,
        "closed_by"    UUID NULL,
        "closed_at"    TIMESTAMPTZ NULL,
        "created_at"   TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_stock_counts" PRIMARY KEY ("id"),
        CONSTRAINT "uq_stock_counts_tenant_id" UNIQUE ("tenant_id", "id"),
        CONSTRAINT "chk_stock_counts_status" CHECK ("status" IN ('OPEN','CLOSED','CANCELLED')),
        CONSTRAINT "fk_stock_counts_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id") ON DELETE CASCADE,
        CONSTRAINT "fk_stock_counts_warehouse" FOREIGN KEY ("tenant_id", "warehouse_id")
          REFERENCES "warehouses" ("tenant_id", "id") ON DELETE CASCADE,
        CONSTRAINT "fk_stock_counts_zone" FOREIGN KEY ("zone_id") REFERENCES "zones" ("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_stock_counts_list" ON "stock_counts" ("tenant_id", "warehouse_id", "created_at" DESC)`,
    );
    await queryRunner.query(`
      CREATE TABLE "stock_count_lines" (
        "id"                UUID NOT NULL DEFAULT gen_random_uuid(),
        "tenant_id"         UUID NOT NULL,
        "count_id"          UUID NOT NULL,
        "inventory_item_id" UUID NOT NULL,
        "cell_id"           UUID NULL,
        "expected_quantity" INTEGER NOT NULL,
        "counted_quantity"  INTEGER NULL,
        "counted_by"        UUID NULL,
        "counted_at"        TIMESTAMPTZ NULL,
        CONSTRAINT "pk_stock_count_lines" PRIMARY KEY ("id"),
        CONSTRAINT "uq_stock_count_lines_item" UNIQUE ("count_id", "inventory_item_id"),
        CONSTRAINT "chk_stock_count_lines_quantity"
          CHECK ("expected_quantity" >= 0 AND ("counted_quantity" IS NULL OR "counted_quantity" >= 0)),
        CONSTRAINT "fk_stock_count_lines_count" FOREIGN KEY ("tenant_id", "count_id")
          REFERENCES "stock_counts" ("tenant_id", "id") ON DELETE CASCADE,
        CONSTRAINT "fk_stock_count_lines_item" FOREIGN KEY ("tenant_id", "inventory_item_id")
          REFERENCES "inventory_items" ("tenant_id", "id") ON DELETE CASCADE,
        CONSTRAINT "fk_stock_count_lines_cell" FOREIGN KEY ("cell_id") REFERENCES "cells" ("id") ON DELETE SET NULL
      )
    `);
    // A database that already has tenant isolation (070) must protect the new tables too; otherwise 070 will.
    await queryRunner.query(`
      DO $$ BEGIN
        IF to_regprocedure('app_protect_tenant_tables()') IS NOT NULL THEN
          PERFORM app_protect_tenant_tables();
        END IF;
      END $$`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "stock_count_lines"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "stock_counts"`);
  }
}
