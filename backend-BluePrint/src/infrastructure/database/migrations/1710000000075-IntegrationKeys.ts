import { MigrationInterface, QueryRunner } from 'typeorm';

/** Keys of external systems (ERP, shop). Only a SHA-256 of the key is stored. */
export class IntegrationKeys1710000000075 implements MigrationInterface {
  name = 'IntegrationKeys1710000000075';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE integration_keys (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        name varchar(100) NOT NULL,
        key_hash char(64) NOT NULL UNIQUE,
        key_prefix varchar(16) NOT NULL,
        can_write boolean NOT NULL DEFAULT false,
        created_by uuid REFERENCES users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        last_used_at timestamptz,
        revoked_at timestamptz
      )`);
    await q.query(
      `CREATE INDEX idx_integration_keys_tenant ON integration_keys (tenant_id, created_at DESC)`,
    );
    await q.query(`CREATE INDEX idx_orders_integration_feed ON orders (tenant_id, updated_at, id)`);
    await q.query(`SELECT app_protect_tenant_tables()`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX idx_orders_integration_feed`);
    await q.query(`DROP TABLE integration_keys`);
  }
}
