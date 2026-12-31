import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateInboundReceipts1710000000018 implements MigrationInterface {
  name = 'CreateInboundReceipts1710000000018';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE IF NOT EXISTS inbound_receipts (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      order_id uuid NOT NULL,
      order_item_id uuid NOT NULL,
      inventory_item_id uuid,
      expected_quantity int NOT NULL,
      accepted int NOT NULL,
      discrepancy int NOT NULL
    )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS inbound_receipts`);
  }
}
