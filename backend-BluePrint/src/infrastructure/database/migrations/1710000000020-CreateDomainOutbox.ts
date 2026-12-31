import { MigrationInterface, QueryRunner } from 'typeorm';

/** Append-only domain event log. Not applied to the developer database by this change. */
export class CreateDomainOutbox1710000000020 implements MigrationInterface {
  name = 'CreateDomainOutbox1710000000020';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "domain_outbox" (
        "id"            VARCHAR(240) NOT NULL,
        "tenant_id"     UUID         NOT NULL,
        "type"          VARCHAR(80)  NOT NULL,
        "aggregate_id"  VARCHAR(80)  NOT NULL,
        "payload"       JSONB        NOT NULL DEFAULT '{}',
        "occurred_at"   TIMESTAMPTZ  NOT NULL,
        "created_at"    TIMESTAMPTZ  NOT NULL DEFAULT now(),
        CONSTRAINT "pk_domain_outbox" PRIMARY KEY ("id"),
        CONSTRAINT "fk_domain_outbox_tenant" FOREIGN KEY ("tenant_id")
          REFERENCES "tenants" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_domain_outbox_cursor" ON "domain_outbox" ("occurred_at", "id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_domain_outbox_tenant" ON "domain_outbox" ("tenant_id", "occurred_at", "id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_domain_outbox_tenant"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_domain_outbox_cursor"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "domain_outbox"`);
  }
}
