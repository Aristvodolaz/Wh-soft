import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Plan limits become rules. They apply only to organisations whose plan was assigned by a platform
 * administrator (plan_assigned_at), so the never-enforced column defaults do not block existing ones.
 * NULL max_* = unlimited. NULL plan_modules = every optimisation module.
 * The check is a trigger because rows appear through several paths (employee form, invitation,
 * reactivation, warehouse form); the tenant row lock serialises concurrent inserts.
 */
export class PlanLimits1710000000065 implements MigrationInterface {
  name = 'PlanLimits1710000000065';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE tenants
        ALTER COLUMN max_users DROP NOT NULL,
        ALTER COLUMN max_warehouses DROP NOT NULL,
        ADD COLUMN plan_assigned_at timestamptz,
        ADD COLUMN plan_modules jsonb
    `);
    await q.query(`
      CREATE FUNCTION enforce_plan_limit() RETURNS trigger LANGUAGE plpgsql AS $fn$
      DECLARE
        lim integer;
        used integer;
      BEGIN
        IF NOT NEW.is_active OR (TG_OP = 'UPDATE' AND OLD.is_active AND OLD.tenant_id = NEW.tenant_id) THEN
          RETURN NEW;
        END IF;
        SELECT CASE TG_TABLE_NAME WHEN 'users' THEN max_users ELSE max_warehouses END INTO lim
          FROM tenants WHERE id = NEW.tenant_id AND plan_assigned_at IS NOT NULL
          FOR NO KEY UPDATE;
        IF lim IS NULL THEN
          RETURN NEW;
        END IF;
        EXECUTE format('SELECT count(*) FROM %I.%I WHERE tenant_id = $1 AND is_active AND id <> $2', TG_TABLE_SCHEMA, TG_TABLE_NAME)
          INTO used USING NEW.tenant_id, NEW.id;
        IF used >= lim THEN
          RAISE EXCEPTION '%', CASE TG_TABLE_NAME WHEN 'users' THEN 'PLAN_USER_LIMIT' ELSE 'PLAN_WAREHOUSE_LIMIT' END
            USING ERRCODE = 'IV001', DETAIL = lim::text;
        END IF;
        RETURN NEW;
      END
      $fn$
    `);
    for (const table of ['users', 'warehouses']) {
      await q.query(`
        CREATE TRIGGER trg_${table}_plan_limit BEFORE INSERT OR UPDATE OF is_active, tenant_id ON ${table}
        FOR EACH ROW EXECUTE FUNCTION enforce_plan_limit()
      `);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TRIGGER trg_users_plan_limit ON users`);
    await q.query(`DROP TRIGGER trg_warehouses_plan_limit ON warehouses`);
    await q.query(`DROP FUNCTION enforce_plan_limit()`);
    await q.query(`UPDATE tenants SET max_users = COALESCE(max_users, 2147483647), max_warehouses = COALESCE(max_warehouses, 2147483647)
                    WHERE max_users IS NULL OR max_warehouses IS NULL`);
    await q.query(`
      ALTER TABLE tenants
        DROP COLUMN plan_modules,
        DROP COLUMN plan_assigned_at,
        ALTER COLUMN max_users SET NOT NULL,
        ALTER COLUMN max_warehouses SET NOT NULL
    `);
  }
}
