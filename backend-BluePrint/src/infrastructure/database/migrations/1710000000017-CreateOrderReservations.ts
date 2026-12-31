import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateOrderReservations1710000000017 implements MigrationInterface {
  name = 'CreateOrderReservations1710000000017';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE TABLE IF NOT EXISTS order_reservations (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      order_id uuid NOT NULL,
      order_item_id uuid NOT NULL,
      inventory_item_id uuid NOT NULL,
      quantity int NOT NULL,
      released boolean NOT NULL DEFAULT false
    )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS order_reservations`);
  }
}
