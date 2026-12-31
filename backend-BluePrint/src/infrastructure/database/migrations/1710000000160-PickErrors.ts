import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Picking mistakes found after the pick. One kind of mistake on one order line is one row: a repeated check
 * cannot add it again. Who made the mistake is not stored on purpose, only who registered it.
 * The two indexes let the picking accuracy and the stock turnover read their period, not the whole history.
 */
export class PickErrors1710000000160 implements MigrationInterface {
  name = 'PickErrors1710000000160';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE pick_errors (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
        order_id uuid NOT NULL,
        order_item_id uuid NOT NULL,
        pick_id uuid NOT NULL REFERENCES order_picks (id) ON DELETE CASCADE,
        type varchar(20) NOT NULL
          CHECK (type IN ('MIX_UP', 'SHORTAGE', 'SURPLUS', 'WRONG_ITEM', 'WRONG_LOT', 'WRONG_SERIAL')),
        stage varchar(20) NOT NULL CHECK (stage IN ('AFTER_PICKING', 'CONTROL', 'AFTER_SHIPMENT')),
        quantity integer NOT NULL CHECK (quantity > 0),
        note text,
        registered_by uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_pick_errors_line_type UNIQUE (tenant_id, order_item_id, type),
        FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id) ON DELETE CASCADE,
        FOREIGN KEY (tenant_id, order_item_id) REFERENCES order_items (tenant_id, id) ON DELETE CASCADE
      )`);
    await q.query(`CREATE INDEX idx_pick_errors_order ON pick_errors (tenant_id, order_id)`);
    await q.query(`CREATE INDEX idx_pick_errors_pick ON pick_errors (pick_id)`);
    await q.query(`SELECT app_protect_tenant_tables()`);
    await q.query(`CREATE INDEX idx_order_picks_created ON order_picks (tenant_id, created_at)`);
    await q.query(
      `CREATE INDEX idx_movements_warehouse_completed ON inventory_movements (tenant_id, warehouse_id, completed_at)`,
    );
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX idx_movements_warehouse_completed`);
    await q.query(`DROP INDEX idx_order_picks_created`);
    await q.query(`DROP TABLE pick_errors`);
  }
}
