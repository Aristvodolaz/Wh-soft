import { MigrationInterface, QueryRunner } from 'typeorm';

/** Automatic replenishment of a warehouse. No row means the defaults: on, 24 hours ahead, 12 hours of safety. */
export class ReplenishmentSettings1710000000120 implements MigrationInterface {
  name = 'ReplenishmentSettings1710000000120';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE replenishment_settings (
        tenant_id uuid NOT NULL,
        warehouse_id uuid NOT NULL,
        auto_enabled boolean NOT NULL DEFAULT true,
        lead_time_hours integer NOT NULL DEFAULT 24 CHECK (lead_time_hours BETWEEN 1 AND 336),
        safety_hours integer NOT NULL DEFAULT 12 CHECK (safety_hours BETWEEN 0 AND 336),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (tenant_id, warehouse_id),
        FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id) ON DELETE CASCADE
      )`);
    await q.query(`SELECT app_protect_tenant_tables()`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE replenishment_settings`);
  }
}
