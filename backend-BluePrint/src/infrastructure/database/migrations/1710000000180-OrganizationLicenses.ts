import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Signed licences of on-premise installations. The rows are the history; `tenants` holds what applies now,
 * next to the plan columns that the limit triggers already read. NULL license_id = managed by hand, as before.
 * license_clock_at is the latest time the server has seen: a clock turned back does not revive a licence.
 */
export class OrganizationLicenses1710000000180 implements MigrationInterface {
  name = 'OrganizationLicenses1710000000180';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE organization_licenses (
        id uuid PRIMARY KEY,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        license text NOT NULL,
        issued_at timestamptz NOT NULL,
        activated_at timestamptz NOT NULL,
        activated_by uuid NOT NULL,
        replaced_at timestamptz
      )`);
    await q.query(
      `CREATE INDEX idx_organization_licenses_tenant ON organization_licenses (tenant_id, issued_at DESC)`,
    );
    await q.query(`
      ALTER TABLE tenants
        ADD COLUMN license_id uuid,
        ADD COLUMN license_ends_at timestamptz,
        ADD COLUMN license_clock_at timestamptz`);
    await q.query(`SELECT app_protect_tenant_tables()`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE tenants
        DROP COLUMN license_clock_at, DROP COLUMN license_ends_at, DROP COLUMN license_id`);
    await q.query(`DROP TABLE organization_licenses`);
  }
}
