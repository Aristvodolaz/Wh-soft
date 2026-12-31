import { MigrationInterface, QueryRunner } from 'typeorm';

/** ABC/XYZ thresholds and ergonomic levels of a warehouse. No row means the defaults, equal to the former constants. */
export class SlottingSettings1710000000131 implements MigrationInterface {
  name = 'SlottingSettings1710000000131';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE slotting_settings (
        tenant_id uuid NOT NULL,
        warehouse_id uuid NOT NULL,
        abc_a_pct integer NOT NULL CHECK (abc_a_pct BETWEEN 1 AND 98),
        abc_b_pct integer NOT NULL CHECK (abc_b_pct BETWEEN 2 AND 99),
        xyz_x_pct integer NOT NULL CHECK (xyz_x_pct BETWEEN 1 AND 499),
        xyz_y_pct integer NOT NULL CHECK (xyz_y_pct BETWEEN 2 AND 500),
        heavy_kg numeric(8,1) NOT NULL CHECK (heavy_kg > 0),
        max_heavy_level integer NOT NULL CHECK (max_heavy_level BETWEEN 1 AND 50),
        golden_from integer NOT NULL CHECK (golden_from BETWEEN 1 AND 50),
        golden_to integer NOT NULL CHECK (golden_to BETWEEN 1 AND 50),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CHECK (abc_a_pct < abc_b_pct AND xyz_x_pct < xyz_y_pct AND golden_from <= golden_to),
        PRIMARY KEY (tenant_id, warehouse_id),
        FOREIGN KEY (tenant_id, warehouse_id) REFERENCES warehouses (tenant_id, id) ON DELETE CASCADE
      )`);
    await q.query(`SELECT app_protect_tenant_tables()`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE slotting_settings`);
  }
}
