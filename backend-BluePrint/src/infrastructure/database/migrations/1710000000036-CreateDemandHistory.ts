import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Daily demand loaded from the customer's previous system. Rows are kept exactly as loaded;
 * cleaning happens when the forecast reads them. Forward-only and additive.
 */
export class CreateDemandHistory1710000000036 implements MigrationInterface {
  name = 'CreateDemandHistory1710000000036';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "demand_history" (
        "tenant_id" uuid NOT NULL,
        "warehouse_id" uuid NOT NULL,
        "product_id" uuid NOT NULL,
        "day" date NOT NULL,
        "quantity" numeric(14, 3) NOT NULL,
        "imported_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_demand_history" PRIMARY KEY ("tenant_id", "warehouse_id", "product_id", "day"),
        CONSTRAINT "ck_demand_history_quantity" CHECK ("quantity" >= 0),
        CONSTRAINT "fk_demand_history_warehouse_tenant" FOREIGN KEY ("tenant_id", "warehouse_id")
          REFERENCES "warehouses" ("tenant_id", "id") ON DELETE CASCADE,
        CONSTRAINT "fk_demand_history_product_tenant" FOREIGN KEY ("tenant_id", "product_id")
          REFERENCES "products" ("tenant_id", "id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_demand_history_product" ON "demand_history" ("tenant_id", "product_id")`,
    );
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally empty: forward-only, dropping the table would destroy loaded history.
  }
}
