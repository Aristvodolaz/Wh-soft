import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Row-level security for every table with tenant_id, and for tenants by id. No context means no rows.
 * The application sets app.tenant_id and app.system for each statement (TenantClient).
 * FORCE makes the policies apply to the table owner too. The function is kept in the database: call it in
 * a migration that adds a tenant table. It skips tables that already have the policy.
 */
export class TenantRowLevelSecurity1710000000070 implements MigrationInterface {
  name = 'TenantRowLevelSecurity1710000000070';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE OR REPLACE FUNCTION app_protect_tenant_tables() RETURNS void LANGUAGE plpgsql AS $fn$
      DECLARE
        t record;
        rule text;
      BEGIN
        FOR t IN
          SELECT c.oid, c.relname FROM pg_class c
           WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
             AND (c.relname = 'tenants' OR EXISTS (
               SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped))
             AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation')
        LOOP
          rule := format(
            $r$%I = (SELECT nullif(current_setting('app.tenant_id', true), '')::uuid)
               OR (SELECT current_setting('app.system', true) = 'on')$r$,
            CASE WHEN t.relname = 'tenants' THEN 'id' ELSE 'tenant_id' END);
          EXECUTE format('CREATE POLICY tenant_isolation ON %s USING (%s) WITH CHECK (%s)', t.oid::regclass, rule, rule);
          EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t.oid::regclass);
          EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', t.oid::regclass);
        END LOOP;
      END $fn$`);
    await q.query(`SELECT app_protect_tenant_tables()`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      DO $$
      DECLARE t regclass;
      BEGIN
        FOR t IN SELECT polrelid::regclass FROM pg_policy WHERE polname = 'tenant_isolation' LOOP
          EXECUTE format('DROP POLICY tenant_isolation ON %s', t);
          EXECUTE format('ALTER TABLE %s NO FORCE ROW LEVEL SECURITY', t);
          EXECUTE format('ALTER TABLE %s DISABLE ROW LEVEL SECURITY', t);
        END LOOP;
      END $$`);
    await q.query(`DROP FUNCTION IF EXISTS app_protect_tenant_tables()`);
  }
}
