import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { defaultStorageIds } from '../domain/system-storage';
import { TypeOrmDefaultStorageStore } from './typeorm-default-storage.store';

/**
 * Real PostgreSQL check of the default storage SQL and the migration 026 constraints.
 * Requires RUN_ORG_PG=1 and a migrated database whose name ends with _test (DB_* env vars).
 * Each case creates its own tenant and removes it (cascade) at the end.
 */
const enabled = process.env.RUN_ORG_PG === '1';
const describeIfPg = enabled ? describe : describe.skip;

describeIfPg('organisation profile and default storage (PostgreSQL)', () => {
  let ds: DataSource;
  const tenants: string[] = [];

  const newTenant = async (): Promise<string> => {
    const id = randomUUID();
    tenants.push(id);
    await ds.query(`INSERT INTO "tenants" ("id", "name", "slug") VALUES ($1, 'PG org test', $2)`, [
      id,
      `org-pg-${id}`,
    ]);
    return id;
  };

  beforeAll(async () => {
    const { AppDataSource } = await import('../../../infrastructure/database/data-source');
    ds = AppDataSource;
    if (!ds.isInitialized) await ds.initialize();
  });

  afterAll(async () => {
    for (const id of tenants) await ds.query(`DELETE FROM "tenants" WHERE "id" = $1`, [id]);
    await ds.destroy();
  });

  it('existing-style tenant gets WMS, ACTIVE, no trial and no capabilities enabled', async () => {
    const id = await newTenant();
    const [row] = await ds.query(
      `SELECT "operational_profile", "industry_profile", "subscription_status", "trial_started_at",
              "trial_ends_at", "enabled_capabilities", "plan"
         FROM "tenants" WHERE "id" = $1`,
      [id],
    );
    expect(row).toMatchObject({
      operational_profile: 'WMS',
      industry_profile: 'GENERAL',
      subscription_status: 'ACTIVE',
      trial_started_at: null,
      trial_ends_at: null,
      enabled_capabilities: [],
      plan: 'STARTER',
    });
  });

  it('default storage is created once, is idempotent and stays in tenant scope', async () => {
    const tenant = await newTenant();
    const other = await newTenant();
    const store = new TypeOrmDefaultStorageStore(ds);

    const first = await store.ensure(tenant, defaultStorageIds(tenant));
    const second = await store.ensure(tenant, defaultStorageIds(tenant));
    expect(second).toEqual(first);

    const [counts] = await ds.query(
      `SELECT (SELECT count(*)::int FROM "warehouses" WHERE "tenant_id" = $1) AS w,
              (SELECT count(*)::int FROM "zones" WHERE "tenant_id" = $1) AS z,
              (SELECT count(*)::int FROM "cells" WHERE "tenant_id" = $1) AS c,
              (SELECT count(*)::int FROM "warehouses" WHERE "tenant_id" = $2) AS other_w`,
      [tenant, other],
    );
    expect(counts).toEqual({ w: 1, z: 1, c: 1, other_w: 0 });
  });

  it('a pre-existing warehouse with the same code is reused, not duplicated', async () => {
    const tenant = await newTenant();
    const existing = randomUUID();
    await ds.query(
      `INSERT INTO "warehouses" ("id", "tenant_id", "name", "code") VALUES ($1, $2, 'Hand made', 'SYS-DEFAULT')`,
      [existing, tenant],
    );
    const result = await new TypeOrmDefaultStorageStore(ds).ensure(
      tenant,
      defaultStorageIds(tenant),
    );
    expect(result.warehouseId).toBe(existing);
    const [{ n }] = await ds.query(
      `SELECT count(*)::int AS n FROM "warehouses" WHERE "tenant_id" = $1`,
      [tenant],
    );
    expect(n).toBe(1);
  });

  it('refuses an unknown subscription status at the database', async () => {
    const id = await newTenant();
    await expect(
      ds.query(`UPDATE "tenants" SET "subscription_status" = 'PAUSED' WHERE "id" = $1`, [id]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('refuses a trial whose end is not after its start', async () => {
    const id = await newTenant();
    await expect(
      ds.query(
        `UPDATE "tenants" SET "trial_started_at" = '2027-05-01T00:00:00Z', "trial_ends_at" = '2027-04-30T00:00:00Z'
          WHERE "id" = $1`,
        [id],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('refuses a non-array enabled_capabilities document', async () => {
    const id = await newTenant();
    await expect(
      ds.query(`UPDATE "tenants" SET "enabled_capabilities" = '{"a":1}'::jsonb WHERE "id" = $1`, [
        id,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
