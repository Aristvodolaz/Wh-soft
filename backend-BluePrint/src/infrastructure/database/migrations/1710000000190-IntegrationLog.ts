import { MigrationInterface, QueryRunner } from 'typeorm';

/** Exchange journal: writes of external systems and every refusal. Never the key, the body or a customer name. */
export class IntegrationLog1710000000190 implements MigrationInterface {
  name = 'IntegrationLog1710000000190';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE integration_log (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        key_id uuid REFERENCES integration_keys(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        operation varchar(32) NOT NULL,
        reference varchar(100),
        items integer,
        status smallint NOT NULL,
        code varchar(64),
        message varchar(500),
        duration_ms integer NOT NULL,
        resolved_at timestamptz
      )`);
    await q.query(
      `CREATE INDEX idx_integration_log_tenant ON integration_log (tenant_id, id DESC)`,
    );
    await q.query(
      `CREATE INDEX idx_integration_log_age ON integration_log (tenant_id, created_at)`,
    );
    await q.query(`
      CREATE INDEX idx_integration_log_open ON integration_log (tenant_id, operation, reference)
        WHERE status >= 400 AND resolved_at IS NULL`);
    await q.query(`SELECT app_protect_tenant_tables()`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE integration_log`);
  }
}
