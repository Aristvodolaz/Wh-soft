import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Forward-only. Keeps a diagnostic record of order pick/shipment mismatches.
 *
 * Migration 025 re-derives order_picks.shipped_quantity from order_shipments.deducted and leaves no
 * trace of the value it replaces. This migration adds a journal table and records every order whose
 * shipped total differs from its shipment total at the moment it runs. It never changes order_picks,
 * order_shipments or inventory: a mismatch is evidence for a person to resolve, not a stock decision.
 *
 * Refused cases (shipped more than picked) are recorded with the same details; nothing is corrected.
 * down() is empty: the journal is kept as evidence.
 */
export class OrderReconciliationDiagnostics1710000000030 implements MigrationInterface {
  name = 'OrderReconciliationDiagnostics1710000000030';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "order_reconciliation_diagnostics" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "tenant_id" uuid NOT NULL,
        "order_id" uuid NOT NULL,
        "source" varchar(64) NOT NULL,
        "picked_total" integer NOT NULL,
        "shipped_total" integer NOT NULL,
        "deducted_total" integer NOT NULL,
        "details" jsonb NOT NULL DEFAULT '{}'::jsonb,
        "detected_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "pk_order_reconciliation_diagnostics" PRIMARY KEY ("id"),
        CONSTRAINT "fk_order_reconciliation_diagnostics_tenant" FOREIGN KEY ("tenant_id") REFERENCES "tenants" ("id"),
        CONSTRAINT "fk_order_reconciliation_diagnostics_order" FOREIGN KEY ("order_id") REFERENCES "orders" ("id")
      )
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_order_reconciliation_diagnostics_order"
        ON "order_reconciliation_diagnostics" ("tenant_id", "order_id")
    `);
    // Record only; no UPDATE of order_picks, order_shipments or inventory.
    await queryRunner.query(`
      WITH ship AS (
        SELECT tenant_id, order_id, SUM(deducted)::bigint AS deducted
        FROM order_shipments GROUP BY tenant_id, order_id
      ),
      pk AS (
        SELECT tenant_id, order_id, SUM(quantity)::bigint AS picked, SUM(shipped_quantity)::bigint AS shipped
        FROM order_picks GROUP BY tenant_id, order_id
      ),
      bad AS (
        SELECT COALESCE(s.tenant_id, k.tenant_id) AS tenant_id,
               COALESCE(s.order_id, k.order_id) AS order_id,
               COALESCE(s.deducted, 0) AS deducted,
               COALESCE(k.picked, 0) AS picked,
               COALESCE(k.shipped, 0) AS shipped
        FROM ship s
        FULL OUTER JOIN pk k ON k.tenant_id = s.tenant_id AND k.order_id = s.order_id
        WHERE COALESCE(s.deducted, 0) <> COALESCE(k.shipped, 0)
      )
      INSERT INTO "order_reconciliation_diagnostics"
        ("tenant_id", "order_id", "source", "picked_total", "shipped_total", "deducted_total", "details")
      SELECT tenant_id, order_id, '030_detect', picked, shipped, deducted,
             jsonb_build_object('reason', CASE WHEN deducted > picked THEN 'shipped_more_than_picked' ELSE 'shipped_differs_from_deducted' END)
      FROM bad
    `);
  }

  public async down(_queryRunner: QueryRunner): Promise<void> {
    // Intentionally empty: forward-only. The journal is evidence and is kept.
  }
}
