import { MigrationInterface, QueryRunner } from 'typeorm';

/** Live screens: `websocket.gateway.ts` turns the table name into the event the browser gets. */
const TABLES = ['inventory_items', 'tasks', 'orders'];

/**
 * Tells listeners in which warehouses stock, tasks or orders changed, whichever code path wrote them.
 * PostgreSQL sends the message at commit, once per table, warehouse and transaction; a rollback sends nothing.
 * shortcut: NOTIFY serialises commits database-wide, move to the outbox if writes pass ~1000 commits/s.
 */
export class RowChangeNotify1710000000085 implements MigrationInterface {
  name = 'RowChangeNotify1710000000085';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION notify_rows_changed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_notify('rows_changed', json_build_object(
          'table', TG_TABLE_NAME, 'tenantId', c.tenant_id, 'warehouseId', c.warehouse_id)::text)
        FROM (SELECT DISTINCT tenant_id, warehouse_id FROM changed) c;
        RETURN NULL;
      END $$`);
    for (const table of TABLES) {
      for (const [event, rows] of [
        ['INSERT', 'NEW'],
        ['UPDATE', 'NEW'],
        ['DELETE', 'OLD'],
      ]) {
        await queryRunner.query(`
          CREATE TRIGGER trg_rows_changed_${event.toLowerCase()} AFTER ${event} ON ${table}
          REFERENCING ${rows} TABLE AS changed
          FOR EACH STATEMENT EXECUTE FUNCTION notify_rows_changed()`);
      }
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of TABLES) {
      for (const event of ['insert', 'update', 'delete']) {
        await queryRunner.query(`DROP TRIGGER IF EXISTS trg_rows_changed_${event} ON ${table}`);
      }
    }
    await queryRunner.query(`DROP FUNCTION IF EXISTS notify_rows_changed()`);
  }
}
