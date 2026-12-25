import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Forward-only, additive. Administrator-controlled provisioning:
 * - platform_admins: scope separate from tenant roles (PLATFORM_SUPER_ADMIN, PLATFORM_ADMIN).
 * - organization_invitations: hashed, expiring, single-use tokens for the first organisation admin.
 * - platform_audit_log: append-only record of platform administration actions.
 * - tenants.provisioning_key: idempotency key for organisation creation.
 * - tenants.activated_at: the trial starts at activation, not at creation.
 * - industry_profile now allows the approved industry list (previously GENERAL only).
 */
export class AdministratorProvisioning1710000000027 implements MigrationInterface {
  name = 'AdministratorProvisioning1710000000027';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "tenants"
        ADD COLUMN IF NOT EXISTS "provisioning_key" VARCHAR(64) NULL,
        ADD COLUMN IF NOT EXISTS "activated_at" TIMESTAMPTZ NULL
    `);
    await this.addUnique(
      queryRunner,
      'uq_tenants_provisioning_key',
      'tenants',
      '"provisioning_key"',
    );

    await queryRunner.query(
      `ALTER TABLE "tenants" DROP CONSTRAINT IF EXISTS "chk_tenants_industry_profile"`,
    );
    await queryRunner.query(`
      ALTER TABLE "tenants" ADD CONSTRAINT "chk_tenants_industry_profile" CHECK ("industry_profile" IN (
        'GENERAL','RETAIL','AUTOMOTIVE_SERVICES','REPAIR_SERVICES','ECOMMERCE',
        'MANUFACTURING','WHOLESALE','WAREHOUSE_LOGISTICS'))
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "platform_admins" (
        "user_id"    UUID PRIMARY KEY REFERENCES "users"("id") ON DELETE RESTRICT,
        "role"       VARCHAR(32) NOT NULL,
        "granted_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "revoked_at" TIMESTAMPTZ NULL,
        CONSTRAINT "chk_platform_admins_role" CHECK ("role" IN ('PLATFORM_SUPER_ADMIN', 'PLATFORM_ADMIN'))
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "organization_invitations" (
        "id"          UUID PRIMARY KEY,
        "tenant_id"   UUID NOT NULL REFERENCES "tenants"("id") ON DELETE RESTRICT,
        "email"       VARCHAR(255) NOT NULL,
        "first_name"  VARCHAR(100) NOT NULL,
        "last_name"   VARCHAR(100) NOT NULL,
        "role"        VARCHAR(32) NOT NULL,
        "token_hash"  CHAR(64) NOT NULL,
        "expires_at"  TIMESTAMPTZ NOT NULL,
        "consumed_at" TIMESTAMPTZ NULL,
        "revoked_at"  TIMESTAMPTZ NULL,
        "created_by"  UUID NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT,
        "created_at"  TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_org_invitations_role" CHECK ("role" IN ('SUPER_ADMIN')),
        CONSTRAINT "chk_org_invitations_expiry" CHECK ("expires_at" > "created_at")
      )
    `);
    await this.addUnique(
      queryRunner,
      'uq_org_invitations_token_hash',
      'organization_invitations',
      '"token_hash"',
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_org_invitations_open_per_email"
        ON "organization_invitations" ("tenant_id", lower("email"))
        WHERE "consumed_at" IS NULL AND "revoked_at" IS NULL
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "platform_audit_log" (
        "id"               BIGSERIAL PRIMARY KEY,
        "actor_user_id"    UUID NOT NULL,
        "target_tenant_id" UUID NULL,
        "operation"        VARCHAR(64) NOT NULL,
        "previous_values"  JSONB NULL,
        "new_values"       JSONB NULL,
        "reason"           TEXT NULL,
        "created_at"       TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "ix_platform_audit_target" ON "platform_audit_log" ("target_tenant_id", "created_at")`,
    );
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally empty: forward-only. Dropping these tables would lose provisioning and audit history.
  }

  private async addUnique(
    queryRunner: QueryRunner,
    name: string,
    table: string,
    column: string,
  ): Promise<void> {
    const [existing] = await queryRunner.query(
      `SELECT 1 AS found FROM pg_constraint WHERE conname = $1`,
      [name],
    );
    if (!existing) {
      await queryRunner.query(`ALTER TABLE "${table}" ADD CONSTRAINT "${name}" UNIQUE (${column})`);
    }
  }
}
