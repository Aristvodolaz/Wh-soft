import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Forward-only corrective migration for 023 and 024.
 *
 * 1. The 023 and 024 guards looked up constraints by name only (pg_constraint.conname, not scoped to
 *    the table). A constraint with the same name on another table would make them skip silently.
 *    This re-checks both on order_picks and adds whichever is missing.
 *
 * 2. Backfill check. 024 set shipped_quantity = quantity for every pick of an order that has any
 *    order_shipments row. The invariant the domain keeps is: for every order,
 *    SUM(order_picks.shipped_quantity) = SUM(order_shipments.deducted). Legacy shipments deducted the
 *    whole pick set, so 024 satisfies it. Any order that does not satisfy it is re-derived here:
 *    the shipped total is allocated to picks in pick order (created_at, id), the same order the
 *    ship command uses. An order that shipped more than it picked cannot be derived, so the
 *    migration refuses and names the orders. Shipments and stock are never changed.
 *
 * Idempotent: on a database where every order already satisfies the invariant, step 2 changes nothing.
 * down() is empty.
 */
export class OrderPickShipmentReconcile1710000000025 implements MigrationInterface {
  name = 'OrderPickShipmentReconcile1710000000025';

  private static readonly INCONSISTENT_ORDERS = `
    WITH ship AS (
      SELECT tenant_id, order_id, SUM(deducted)::bigint AS deducted
      FROM order_shipments GROUP BY tenant_id, order_id
    ),
    pk AS (
      SELECT tenant_id, order_id, SUM(quantity)::bigint AS picked, SUM(shipped_quantity)::bigint AS shipped
      FROM order_picks GROUP BY tenant_id, order_id
    ),
    bad AS (
      SELECT COALESCE(s.tenant_id, k.tenant_id) AS tenant_id,
             COALESCE(s.order_id, k.order_id) AS order_id,
             COALESCE(s.deducted, 0) AS deducted,
             COALESCE(k.picked, 0) AS picked
      FROM ship s
      FULL OUTER JOIN pk k ON k.tenant_id = s.tenant_id AND k.order_id = s.order_id
      WHERE COALESCE(s.deducted, 0) <> COALESCE(k.shipped, 0)
    )`;

  public async up(queryRunner: QueryRunner): Promise<void> {
    const [check] = await queryRunner.query(
      `SELECT 1 AS found FROM pg_constraint WHERE conrelid = 'order_picks'::regclass AND conname = 'chk_order_picks_shipped'`,
    );
    if (!check) {
      await queryRunner.query(`
        ALTER TABLE "order_picks" ADD CONSTRAINT "chk_order_picks_shipped"
        CHECK ("shipped_quantity" >= 0 AND "shipped_quantity" <= "quantity")
      `);
    }
    const [fk] = await queryRunner.query(
      `SELECT 1 AS found FROM pg_constraint WHERE conrelid = 'order_picks'::regclass AND conname = 'fk_order_picks_line_of_order'`,
    );
    if (!fk) {
      await queryRunner.query(`
        ALTER TABLE "order_picks" ADD CONSTRAINT "fk_order_picks_line_of_order"
        FOREIGN KEY ("tenant_id", "order_id", "order_item_id")
        REFERENCES "order_items" ("tenant_id", "order_id", "id")
      `);
    }

    const over: Array<{ order_id: string }> = await queryRunner.query(
      `${OrderPickShipmentReconcile1710000000025.INCONSISTENT_ORDERS}
       SELECT order_id FROM bad WHERE deducted > picked LIMIT 5`,
    );
    if (over.length > 0) {
      throw new Error(
        `Refusing to reconcile order picks: order(s) shipped more than was picked, e.g. ${over
          .map((r) => r.order_id)
          .join(', ')}. Resolve manually; this migration does not change shipments or stock.`,
      );
    }

    await queryRunner.query(`
      ${OrderPickShipmentReconcile1710000000025.INCONSISTENT_ORDERS},
      ranked AS (
        SELECT p.id, p.tenant_id, p.quantity, b.deducted,
               COALESCE(SUM(p.quantity) OVER (
                 PARTITION BY p.tenant_id, p.order_id
                 ORDER BY p.created_at, p.id
                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS prior
        FROM order_picks p
        JOIN bad b ON b.tenant_id = p.tenant_id AND b.order_id = p.order_id
      )
      UPDATE order_picks p
      SET shipped_quantity = LEAST(r.quantity, GREATEST(0, r.deducted - r.prior))::int
      FROM ranked r
      WHERE p.id = r.id AND p.tenant_id = r.tenant_id
        AND p.shipped_quantity <> LEAST(r.quantity, GREATEST(0, r.deducted - r.prior))::int
    `);

    const [left] = await queryRunner.query(
      `${OrderPickShipmentReconcile1710000000025.INCONSISTENT_ORDERS} SELECT COUNT(*)::int AS n FROM bad`,
    );
    if (Number(left?.n ?? 0) > 0) {
      throw new Error(`Order pick reconciliation left ${left.n} inconsistent order(s).`);
    }
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally empty: forward-only. Reverting would restore values that do not match shipments.
  }
}
