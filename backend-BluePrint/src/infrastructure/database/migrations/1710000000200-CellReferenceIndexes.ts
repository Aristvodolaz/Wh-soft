import { MigrationInterface, QueryRunner } from 'typeorm';

const COLUMNS = [
  ['inventory_movements', 'from_cell_id'],
  ['inventory_movements', 'to_cell_id'],
  ['tasks', 'from_cell_id'],
  ['tasks', 'to_cell_id'],
  ['stock_count_lines', 'cell_id'],
];

/** Deleting a zone checks these foreign keys once per cell; without an index each check reads the whole table. */
export class CellReferenceIndexes1710000000200 implements MigrationInterface {
  name = 'CellReferenceIndexes1710000000200';

  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [table, column] of COLUMNS) {
      await queryRunner.query(
        `CREATE INDEX IF NOT EXISTS "idx_${table}_${column}" ON "${table}" ("${column}") WHERE "${column}" IS NOT NULL`,
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [table, column] of COLUMNS) {
      await queryRunner.query(`DROP INDEX IF EXISTS "idx_${table}_${column}"`);
    }
  }
}
