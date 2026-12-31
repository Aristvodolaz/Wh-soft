import { MigrationInterface, QueryRunner } from 'typeorm';

/** Two organisations may print the same cell barcodes; the index was unique across all of them. */
export class CellBarcodePerTenant1710000000101 implements MigrationInterface {
  name = 'CellBarcodePerTenant1710000000101';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX uq_cells_barcode`);
    await q.query(
      `CREATE UNIQUE INDEX uq_cells_barcode ON cells (tenant_id, barcode) WHERE barcode IS NOT NULL`,
    );
  }

  /** Fails when two organisations already share a barcode: change one of them first. */
  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX uq_cells_barcode`);
    await q.query(
      `CREATE UNIQUE INDEX uq_cells_barcode ON cells (barcode) WHERE barcode IS NOT NULL`,
    );
  }
}
