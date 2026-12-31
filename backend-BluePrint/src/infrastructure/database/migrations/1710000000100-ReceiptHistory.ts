import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Who received a supply line, when, and whether it was closed early with a shortage.
 * Rows written before this migration keep a NULL time and person: they were never recorded.
 */
export class ReceiptHistory1710000000100 implements MigrationInterface {
  name = 'ReceiptHistory1710000000100';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE inbound_receipts
        ADD COLUMN closes_line boolean NOT NULL DEFAULT false,
        ADD COLUMN performed_by uuid,
        ADD COLUMN note text,
        ADD COLUMN created_at timestamptz`);
    await q.query(`ALTER TABLE inbound_receipts ALTER COLUMN created_at SET DEFAULT now()`);
    await q.query(
      `CREATE INDEX idx_inbound_receipts_line ON inbound_receipts (tenant_id, order_item_id)`,
    );
    await q.query(
      `CREATE INDEX idx_inbound_receipts_order ON inbound_receipts (tenant_id, order_id)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX idx_inbound_receipts_order`);
    await q.query(`DROP INDEX idx_inbound_receipts_line`);
    await q.query(`
      ALTER TABLE inbound_receipts
        DROP COLUMN created_at, DROP COLUMN note, DROP COLUMN performed_by, DROP COLUMN closes_line`);
  }
}
