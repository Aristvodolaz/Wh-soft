import { MigrationInterface, QueryRunner } from 'typeorm';

/** The order of `limitToListPage`, as in migration 060. */
const AT = `(date_trunc('milliseconds', "created_at" AT TIME ZONE 'UTC')) DESC, "id" DESC`;
const journal = (extra: string) =>
  `CREATE INDEX "idx_movements_list_page" ON "inventory_movements" ("tenant_id", "warehouse_id", ${AT}${extra}) WHERE "status" = 'COMPLETED'`;

/**
 * With row-level security an index serves only leakproof comparisons of bare columns, so TRIM and date_trunc read rows.
 * - Old versions saved a SKU with spaces around it. PostgreSQL keeps the trimmed form in a column, which can be indexed.
 * - The journal index also carries `created_at`: a period or a deep page is found in the index, without the rows.
 */
export class SearchIndexes1710000000250 implements MigrationInterface {
  name = 'SearchIndexes1710000000250';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "products" ADD COLUMN "sku_trimmed" text GENERATED ALWAYS AS (TRIM("sku")) STORED`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_products_sku_trimmed" ON "products" ("tenant_id", "sku_trimmed")`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_movements_list_page"`);
    await queryRunner.query(journal(', "created_at"'));
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_movements_list_page"`);
    await queryRunner.query(journal(''));
    await queryRunner.query(`ALTER TABLE "products" DROP COLUMN "sku_trimmed"`);
  }
}
