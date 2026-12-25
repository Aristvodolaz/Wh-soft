import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Vehicle catalogue (body size in cm, payload in kg) and the LOAD task type.
 * Forward-only and additive.
 */
export class CreateVehicles1710000000037 implements MigrationInterface {
  name = 'CreateVehicles1710000000037';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "vehicles" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "name" varchar(100) NOT NULL,
        "plate" varchar(20),
        "length_cm" numeric(8, 1) NOT NULL,
        "width_cm" numeric(8, 1) NOT NULL,
        "height_cm" numeric(8, 1) NOT NULL,
        "max_payload_kg" numeric(10, 1) NOT NULL,
        "axles" jsonb,
        "is_active" boolean NOT NULL DEFAULT true,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_vehicles" PRIMARY KEY ("id"),
        CONSTRAINT "ck_vehicles_size" CHECK (
          "length_cm" > 0 AND "width_cm" > 0 AND "height_cm" > 0 AND "max_payload_kg" > 0
        ),
        CONSTRAINT "fk_vehicles_tenant" FOREIGN KEY ("tenant_id")
          REFERENCES "tenants" ("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_vehicles_active_plate"
        ON "vehicles" ("tenant_id", "plate") WHERE "is_active" AND "plate" IS NOT NULL
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_vehicles_tenant" ON "vehicles" ("tenant_id")`,
    );
    await queryRunner.query(
      `ALTER TYPE "public"."task_type_enum" ADD VALUE IF NOT EXISTS 'LOAD'`,
    );
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally empty: forward-only; dropping the table would destroy the catalogue.
  }
}
