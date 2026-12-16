import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateUserSessions1710000000014 implements MigrationInterface {
  name = 'CreateUserSessions1710000000014';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users"
        ADD COLUMN "failed_login_attempts" INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN "login_locked_until" TIMESTAMPTZ
    `);

    await queryRunner.query(`
      CREATE TABLE "user_sessions" (
        "id"                     UUID         NOT NULL DEFAULT gen_random_uuid(),
        "tenant_id"              UUID         NOT NULL,
        "user_id"                UUID         NOT NULL,
        "refresh_hash"           VARCHAR(64)  NOT NULL,
        "previous_refresh_hash"  VARCHAR(64),
        "expires_at"             TIMESTAMPTZ  NOT NULL,
        "rotated_at"             TIMESTAMPTZ,
        "revoked_at"             TIMESTAMPTZ,
        "created_at"             TIMESTAMPTZ  NOT NULL DEFAULT now(),
        "updated_at"             TIMESTAMPTZ  NOT NULL DEFAULT now(),
        CONSTRAINT "pk_user_sessions" PRIMARY KEY ("id"),
        CONSTRAINT "fk_user_sessions_tenant" FOREIGN KEY ("tenant_id")
          REFERENCES "tenants" ("id") ON DELETE CASCADE,
        CONSTRAINT "fk_user_sessions_user" FOREIGN KEY ("user_id")
          REFERENCES "users" ("id") ON DELETE CASCADE,
        CONSTRAINT "uq_user_sessions_refresh_hash" UNIQUE ("refresh_hash")
      )
    `);

    await queryRunner.query(`
      CREATE INDEX "idx_user_sessions_user" ON "user_sessions" ("user_id")
      WHERE "revoked_at" IS NULL
    `);

    await queryRunner.query(`
      CREATE TRIGGER "trg_user_sessions_updated_at"
      BEFORE UPDATE ON "user_sessions"
      FOR EACH ROW
      EXECUTE FUNCTION update_updated_at_column();
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS "trg_user_sessions_updated_at" ON "user_sessions"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "user_sessions"`);
    await queryRunner.query(`
      ALTER TABLE "users"
        DROP COLUMN IF EXISTS "login_locked_until",
        DROP COLUMN IF EXISTS "failed_login_attempts"
    `);
  }
}
