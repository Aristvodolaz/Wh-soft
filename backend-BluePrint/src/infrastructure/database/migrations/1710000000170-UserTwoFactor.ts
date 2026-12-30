import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Second factor of a privileged user. `secret` is encrypted with TWO_FACTOR_KEY; recovery codes are SHA-256.
 * enabled_at NULL: the secret was issued but not yet confirmed with a code, sign-in does not ask for one.
 */
export class UserTwoFactor1710000000170 implements MigrationInterface {
  name = 'UserTwoFactor1710000000170';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE user_two_factor (
        user_id uuid PRIMARY KEY,
        tenant_id uuid NOT NULL,
        secret text NOT NULL,
        enabled_at timestamptz,
        last_step bigint NOT NULL DEFAULT 0,
        recovery_hashes text[] NOT NULL DEFAULT '{}',
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT fk_user_two_factor_user_tenant FOREIGN KEY (tenant_id, user_id)
          REFERENCES users (tenant_id, id) ON DELETE CASCADE
      )`);
    await q.query(`SELECT app_protect_tenant_tables()`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE user_two_factor`);
  }
}
