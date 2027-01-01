import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Tells every API process whose access has changed, whichever code path or script wrote it, so open sockets
 * follow at once (`websocket.gateway.ts`). PostgreSQL sends the message at commit.
 */
export class AccessChangeNotify1710000000230 implements MigrationInterface {
  name = 'AccessChangeNotify1710000000230';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE FUNCTION notify_access_changed() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_notify('access_changed', to_jsonb(NEW) ->> TG_ARGV[0]);
        RETURN NULL;
      END $$`);
    await q.query(`
      CREATE TRIGGER trg_access_changed AFTER UPDATE ON users FOR EACH ROW
      WHEN (OLD.read_warehouse_ids IS DISTINCT FROM NEW.read_warehouse_ids
            OR OLD.role IS DISTINCT FROM NEW.role OR OLD.is_active IS DISTINCT FROM NEW.is_active)
      EXECUTE FUNCTION notify_access_changed('id')`);
    await q.query(`
      CREATE TRIGGER trg_access_changed AFTER UPDATE ON user_sessions FOR EACH ROW
      WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
      EXECUTE FUNCTION notify_access_changed('user_id')`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TRIGGER trg_access_changed ON user_sessions`);
    await q.query(`DROP TRIGGER trg_access_changed ON users`);
    await q.query(`DROP FUNCTION notify_access_changed()`);
  }
}
