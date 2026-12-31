import { MigrationInterface, QueryRunner } from 'typeorm';

/** Whether the session was opened with a PIN: a new PIN closes only such sessions. NULL: opened before this column. */
export class SessionPin1710000000220 implements MigrationInterface {
  name = 'SessionPin1710000000220';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE user_sessions ADD COLUMN pin boolean`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE user_sessions DROP COLUMN pin`);
  }
}
