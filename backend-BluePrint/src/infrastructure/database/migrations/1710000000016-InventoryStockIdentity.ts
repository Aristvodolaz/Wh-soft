import { MigrationInterface, QueryRunner } from 'typeorm';

export class InventoryStockIdentity1710000000016 implements MigrationInterface {
  name = 'InventoryStockIdentity1710000000016';

  public async up(queryRunner: QueryRunner): Promise<void> {
    const checks = [
      {
        name: 'duplicate stock identity',
        sql: `SELECT count(*)::int AS n FROM (
          SELECT 1 FROM inventory_items
          GROUP BY tenant_id, warehouse_id, product_id,
            COALESCE(cell_id, '00000000-0000-0000-0000-000000000000'::uuid),
            COALESCE(lot_number, ''),
            COALESCE(serial_number, ''),
            COALESCE(expiry_date, DATE '0001-01-01')
          HAVING count(*) > 1
        ) d`,
      },
      {
        name: 'duplicate serial',
        sql: `SELECT count(*)::int AS n FROM (
          SELECT 1 FROM inventory_items
          WHERE serial_number IS NOT NULL
          GROUP BY tenant_id, serial_number
          HAVING count(*) > 1
        ) d`,
      },
      {
        name: 'serial quantity above one',
        sql: `SELECT count(*)::int AS n FROM inventory_items
          WHERE serial_number IS NOT NULL AND quantity > 1`,
      },
    ];
    for (const check of checks) {
      const [row] = await queryRunner.query(check.sql);
      const count = Number(row?.n ?? 0);
      if (count > 0) {
        throw new Error(
          `Refusing stock identity indexes: ${count} ${check.name} row group(s). Fix them manually. This migration does not delete data.`,
        );
      }
    }

    await queryRunner.query(`
      ALTER TABLE inventory_items
      ADD CONSTRAINT chk_inventory_serial_qty
      CHECK (serial_number IS NULL OR (quantity >= 0 AND quantity <= 1))
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_inventory_serial_per_tenant
      ON inventory_items (tenant_id, serial_number)
      WHERE serial_number IS NOT NULL
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX uq_inventory_stock_identity ON inventory_items (
        tenant_id,
        warehouse_id,
        product_id,
        COALESCE(cell_id, '00000000-0000-0000-0000-000000000000'::uuid),
        COALESCE(lot_number, ''),
        COALESCE(serial_number, ''),
        COALESCE(expiry_date, DATE '0001-01-01')
      )
    `);
    await queryRunner.query(`
      ALTER TABLE inventory_movements
        ADD COLUMN lot_number VARCHAR(100),
        ADD COLUMN serial_number VARCHAR(100),
        ADD COLUMN expiry_date DATE
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE inventory_movements DROP COLUMN IF EXISTS expiry_date`);
    await queryRunner.query(`ALTER TABLE inventory_movements DROP COLUMN IF EXISTS serial_number`);
    await queryRunner.query(`ALTER TABLE inventory_movements DROP COLUMN IF EXISTS lot_number`);
    await queryRunner.query(`DROP INDEX IF EXISTS uq_inventory_stock_identity`);
    await queryRunner.query(`DROP INDEX IF EXISTS uq_inventory_serial_per_tenant`);
    await queryRunner.query(
      `ALTER TABLE inventory_items DROP CONSTRAINT IF EXISTS chk_inventory_serial_qty`,
    );
  }
}
