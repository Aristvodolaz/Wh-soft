import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A supply whose every line is received or closed is now DELIVERED («Завершён») at once. Supplies received before
 * that rule stayed CONFIRMED for ever: they get the status with the time of their last receipt.
 */
export class CompleteReceivedSupplies1710000000210 implements MigrationInterface {
  name = 'CompleteReceivedSupplies1710000000210';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE orders o SET status = 'DELIVERED',
             delivered_at = COALESCE((SELECT MAX(created_at) FROM inbound_receipts WHERE order_id = o.id), now())
      WHERE o.type = 'INBOUND' AND o.status = 'CONFIRMED'
        AND EXISTS (SELECT 1 FROM inbound_receipts r WHERE r.order_id = o.id)
        AND NOT EXISTS (
          SELECT 1 FROM order_items oi
          LEFT JOIN inbound_receipts r ON r.order_item_id = oi.id
          WHERE oi.order_id = o.id
          GROUP BY oi.id, oi.requested_quantity
          HAVING COALESCE(SUM(r.accepted), 0) < oi.requested_quantity AND NOT COALESCE(bool_or(r.closes_line), false))
    `);
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally empty: which supplies were completed here and which by a receipt is not recorded.
  }
}
