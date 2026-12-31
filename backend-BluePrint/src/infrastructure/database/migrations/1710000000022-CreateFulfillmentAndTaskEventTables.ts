import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Creates five tables that application code reads and writes but no earlier migration defined:
 * order_picks, order_shipments, task_events, task_effects, slotting_applications.
 *
 * Forward-only and additive. Requires migrations 015 (tenant parent uniques) and 016.
 * IF NOT EXISTS is guarded: if a table already exists, its required columns are verified and
 * the migration fails when they are missing, so an incompatible table is never accepted silently.
 * down() is intentionally empty: dropping these tables could destroy fulfillment and task history.
 */
export class CreateFulfillmentAndTaskEventTables1710000000022 implements MigrationInterface {
  name = 'CreateFulfillmentAndTaskEventTables1710000000022';

  private static readonly REQUIRED_COLUMNS: Record<string, string[]> = {
    order_picks: [
      'id',
      'tenant_id',
      'order_id',
      'order_item_id',
      'inventory_item_id',
      'cell_id',
      'lot_number',
      'quantity',
      'barcode',
    ],
    order_shipments: ['id', 'tenant_id', 'order_id', 'deducted', 'partial'],
    task_events: ['id', 'tenant_id', 'task_id', 'event_name'],
    task_effects: ['id', 'tenant_id', 'task_id'],
    slotting_applications: ['tenant_id', 'warehouse_id', 'plan_id'],
  };

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Parent keys for tenant-aware composite foreign keys. Adding (tenant_id, id) to a table whose id is
    // already unique cannot fail on existing data.
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_order_items_tenant_id" ON "order_items" ("tenant_id", "id")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "uq_tasks_tenant_id" ON "tasks" ("tenant_id", "id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "order_picks" (
        "id"                UUID NOT NULL,
        "tenant_id"         UUID NOT NULL,
        "order_id"          UUID NOT NULL,
        "order_item_id"     UUID NOT NULL,
        "inventory_item_id" UUID NOT NULL,
        "cell_id"           UUID NULL,
        "lot_number"        VARCHAR(255) NULL,
        "quantity"          INTEGER NOT NULL,
        "barcode"           VARCHAR(255) NOT NULL,
        "created_at"        TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_order_picks" PRIMARY KEY ("id"),
        CONSTRAINT "chk_order_picks_quantity" CHECK ("quantity" > 0),
        CONSTRAINT "fk_order_picks_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id"),
        CONSTRAINT "fk_order_picks_order_tenant" FOREIGN KEY ("tenant_id", "order_id")
          REFERENCES "orders" ("tenant_id", "id"),
        CONSTRAINT "fk_order_picks_order_item_tenant" FOREIGN KEY ("tenant_id", "order_item_id")
          REFERENCES "order_items" ("tenant_id", "id"),
        CONSTRAINT "fk_order_picks_inventory_item_tenant" FOREIGN KEY ("tenant_id", "inventory_item_id")
          REFERENCES "inventory_items" ("tenant_id", "id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "idx_order_picks_order" ON "order_picks" ("tenant_id", "order_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "order_shipments" (
        "id"         UUID NOT NULL,
        "tenant_id"  UUID NOT NULL,
        "order_id"   UUID NOT NULL,
        "deducted"   INTEGER NOT NULL,
        "partial"    BOOLEAN NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_order_shipments" PRIMARY KEY ("id"),
        CONSTRAINT "chk_order_shipments_deducted" CHECK ("deducted" >= 0),
        CONSTRAINT "fk_order_shipments_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id"),
        CONSTRAINT "fk_order_shipments_order_tenant" FOREIGN KEY ("tenant_id", "order_id")
          REFERENCES "orders" ("tenant_id", "id")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "task_events" (
        "id"         UUID NOT NULL,
        "tenant_id"  UUID NOT NULL,
        "task_id"    UUID NOT NULL,
        "event_name" VARCHAR(100) NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_task_events" PRIMARY KEY ("id"),
        CONSTRAINT "fk_task_events_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id"),
        CONSTRAINT "fk_task_events_task_tenant" FOREIGN KEY ("tenant_id", "task_id")
          REFERENCES "tasks" ("tenant_id", "id")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "task_effects" (
        "id"         UUID NOT NULL,
        "tenant_id"  UUID NOT NULL,
        "task_id"    UUID NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_task_effects" PRIMARY KEY ("id"),
        CONSTRAINT "fk_task_effects_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id"),
        CONSTRAINT "fk_task_effects_task_tenant" FOREIGN KEY ("tenant_id", "task_id")
          REFERENCES "tasks" ("tenant_id", "id")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "slotting_applications" (
        "tenant_id"    UUID NOT NULL,
        "warehouse_id" UUID NOT NULL,
        "plan_id"      VARCHAR(128) NOT NULL,
        "applied_at"   TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_slotting_applications" PRIMARY KEY ("tenant_id", "warehouse_id", "plan_id"),
        CONSTRAINT "fk_slotting_applications_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id"),
        CONSTRAINT "fk_slotting_applications_warehouse_tenant" FOREIGN KEY ("tenant_id", "warehouse_id")
          REFERENCES "warehouses" ("tenant_id", "id")
      )
    `);

    // Guard against a pre-existing table with an incompatible shape (IF NOT EXISTS would accept it).
    for (const [table, columns] of Object.entries(
      CreateFulfillmentAndTaskEventTables1710000000022.REQUIRED_COLUMNS,
    )) {
      const rows: Array<{ column_name: string }> = await queryRunner.query(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1`,
        [table],
      );
      const present = new Set(rows.map((r) => r.column_name));
      const missing = columns.filter((c) => !present.has(c));
      if (missing.length > 0) {
        throw new Error(
          `Table ${table} exists but lacks required column(s): ${missing.join(', ')}. Resolve manually; this migration does not alter existing tables.`,
        );
      }
    }
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally empty. Forward-only migration; see class comment.
  }
}
