/**
 * Database Seeder — creates the initial tenant, users, warehouse, and demo data.
 *
 * Usage:
 *   npm run db:seed
 *
 * Demo org for screenshots (tenant: blueprint-log):
 *   Admin:   dmytro.admin@blueprint.com  / Password123!
 *   Manager: ivan.manager@blueprint.com  / Password123!
 *   Worker:  stepan.worker@blueprint.com / Password123!
 *   Analyst: olena.analyst@blueprint.com / Password123!
 *
 * Environment:
 *   Requires a valid .env file with DB_* variables.
 *   SEED_TENANT_NAME    — tenant display name   (default: "WMS Demo")
 *   SEED_TENANT_SLUG    — tenant URL slug        (default: "wms-demo")
 *   SEED_ADMIN_EMAIL    — super admin email      (default: "admin@wms-demo.com")
 *   SEED_ADMIN_PASSWORD — super admin password   (required; no default)
 */

import 'reflect-metadata';
import * as dotenv from 'dotenv';
import * as path from 'path';
import * as bcrypt from 'bcryptjs';
import { AppDataSource } from '../data-source';
import { seedDemoData } from './seed-demo-data';
import { assertDemoSeedAllowed } from './seed-policy';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const BCRYPT_ROUNDS = 12;

async function seed(): Promise<void> {
  const bootstrapOnly = process.argv.includes('--bootstrap-only');
  if (!bootstrapOnly) assertDemoSeedAllowed();
  if (!process.env.SEED_ADMIN_PASSWORD) throw new Error('SEED_ADMIN_PASSWORD is required');

  console.log('[Seed] Connecting to database…');
  await AppDataSource.initialize();

  const queryRunner = AppDataSource.createQueryRunner();
  await queryRunner.connect();
  await queryRunner.startTransaction();

  try {
    const tenantName = process.env.SEED_TENANT_NAME ?? 'WMS Demo';
    const tenantSlug = process.env.SEED_TENANT_SLUG ?? 'wms-demo';
    const adminEmail = process.env.SEED_ADMIN_EMAIL ?? 'admin@wms-demo.com';
    const adminPassword = process.env.SEED_ADMIN_PASSWORD;

    // ── Check if tenant already exists ───────────────────────────────────────
    const existingTenant = await queryRunner.query(
      `SELECT id FROM tenants WHERE slug = $1 LIMIT 1`,
      [tenantSlug],
    );

    let tenantId: string;

    if (existingTenant.length > 0) {
      tenantId = existingTenant[0].id;
      console.log(`[Seed] Tenant "${tenantSlug}" already exists — skipping.`);
    } else {
      // ── Create tenant ───────────────────────────────────────────────────────
      const [newTenant] = await queryRunner.query(
        `INSERT INTO tenants (name, slug, plan, max_users, max_warehouses)
         VALUES ($1, $2, 'ENTERPRISE', 999, 999)
         RETURNING id`,
        [tenantName, tenantSlug],
      );
      tenantId = newTenant.id;
      console.log(`[Seed] ✓ Tenant created: "${tenantName}" (id: ${tenantId})`);
    }

    // ── Check if admin user already exists ───────────────────────────────────
    const existingUser = await queryRunner.query(
      `SELECT id FROM users WHERE tenant_id = $1 AND email = $2 LIMIT 1`,
      [tenantId, adminEmail],
    );

    if (existingUser.length > 0) {
      console.log(`[Seed] Admin user "${adminEmail}" already exists — skipping.`);
    } else {
      // ── Create super admin ──────────────────────────────────────────────────
      const passwordHash = await bcrypt.hash(adminPassword, BCRYPT_ROUNDS);

      const [newUser] = await queryRunner.query(
        `INSERT INTO users (tenant_id, email, password_hash, first_name, last_name, role)
         VALUES ($1, $2, $3, 'Super', 'Admin', 'SUPER_ADMIN')
         RETURNING id`,
        [tenantId, adminEmail, passwordHash],
      );

      console.log(`[Seed] ✓ Super admin created: "${adminEmail}" (id: ${newUser.id})`);
    }

    if (bootstrapOnly) {
      await queryRunner.commitTransaction();
      console.log('[Seed] ✓ Bootstrap admin complete. Demo data skipped.');
      return;
    }

    // ── Create Test Organization ──────────────────────────────────────────────
    const testOrgName = 'BluePrint Logistics Ltd.';
    const testOrgSlug = 'blueprint-log';
    const warehouseAdminEmail = 'dmytro.admin@blueprint.com';
    const managerEmail = 'ivan.manager@blueprint.com';
    const workerEmail = 'stepan.worker@blueprint.com';
    const testPassword = 'Password123!';

    const existingTestTenant = await queryRunner.query(
      `SELECT id FROM tenants WHERE slug = $1 LIMIT 1`,
      [testOrgSlug],
    );

    let testTenantId: string;
    if (existingTestTenant.length > 0) {
      testTenantId = existingTestTenant[0].id;
      console.log(`[Seed] Test Tenant "${testOrgSlug}" already exists.`);
    } else {
      const [newTestTenant] = await queryRunner.query(
        `INSERT INTO tenants (name, slug, plan, max_users, max_warehouses)
         VALUES ($1, $2, 'BUSINESS', 50, 5)
         RETURNING id`,
        [testOrgName, testOrgSlug],
      );
      testTenantId = newTestTenant.id;
      console.log(`[Seed] ✓ Test Tenant created: "${testOrgName}" (id: ${testTenantId})`);
    }

    // ── Create Warehouse Admin (Organization Admin) ──────────────────────────
    const existingWarehouseAdmin = await queryRunner.query(
      `SELECT id FROM users WHERE tenant_id = $1 AND email = $2 LIMIT 1`,
      [testTenantId, warehouseAdminEmail],
    );

    if (existingWarehouseAdmin.length > 0) {
      console.log(`[Seed] Warehouse admin "${warehouseAdminEmail}" already exists.`);
    } else {
      const hash = await bcrypt.hash(testPassword, BCRYPT_ROUNDS);
      const [newAdmin] = await queryRunner.query(
        `INSERT INTO users (tenant_id, email, password_hash, first_name, last_name, role)
         VALUES ($1, $2, $3, 'Dmytro', 'Admin', 'WAREHOUSE_ADMIN')
         RETURNING id`,
        [testTenantId, warehouseAdminEmail, hash],
      );
      console.log(
        `[Seed] ✓ Warehouse admin created: "${warehouseAdminEmail}" (id: ${newAdmin.id})`,
      );
    }

    // ── Create Warehouse ───────────────────────────────────────────────────────
    const whName = 'Central Distribution Center';
    const whCode = 'CDC-01';
    let warehouseId: string;

    const existingWh = await queryRunner.query(
      `SELECT id FROM warehouses WHERE tenant_id = $1 AND code = $2 LIMIT 1`,
      [testTenantId, whCode],
    );

    if (existingWh.length > 0) {
      warehouseId = existingWh[0].id;
      console.log(`[Seed] Warehouse "${whCode}" already exists.`);
    } else {
      const [newWh] = await queryRunner.query(
        `INSERT INTO warehouses (tenant_id, name, code, address, city, country)
         VALUES ($1, $2, $3, '123 Logistics Ave', 'Kyiv', 'Ukraine')
         RETURNING id`,
        [testTenantId, whName, whCode],
      );
      warehouseId = newWh.id;
      console.log(`[Seed] ✓ Warehouse created: "${whName}" (id: ${newWh.id})`);
    }

    // ── Create Zone ───────────────────────────────────────────────────────────
    const zoneName = 'General Storage Zone';
    const zoneCode = 'GS-01';
    let storageZoneId: string;

    const existingZone = await queryRunner.query(
      `SELECT id FROM zones WHERE warehouse_id = $1 AND code = $2 LIMIT 1`,
      [warehouseId, zoneCode],
    );

    if (existingZone.length > 0) {
      storageZoneId = existingZone[0].id;
      console.log(`[Seed] Zone "${zoneCode}" already exists.`);
    } else {
      const [newZone] = await queryRunner.query(
        `INSERT INTO zones (tenant_id, warehouse_id, name, code, type)
         VALUES ($1, $2, $3, $4, 'STORAGE')
         RETURNING id`,
        [testTenantId, warehouseId, zoneName, zoneCode],
      );
      storageZoneId = newZone.id;
      console.log(`[Seed] ✓ Zone created: "${zoneName}" (code: ${zoneCode})`);
    }

    // ── Create Employees (Manager & Workers) ───────────────────────────────
    const employeesData = [
      { email: managerEmail, firstName: 'Ivan', lastName: 'Manager', role: 'MANAGER' },
      { email: workerEmail, firstName: 'Stepan', lastName: 'Worker', role: 'WORKER' },
      {
        email: 'mariya.worker@blueprint.com',
        firstName: 'Mariya',
        lastName: 'Petrenko',
        role: 'WORKER',
      },
      {
        email: 'andriy.worker@blueprint.com',
        firstName: 'Andriy',
        lastName: 'Kostenko',
        role: 'WORKER',
      },
      {
        email: 'sergiy.worker@blueprint.com',
        firstName: 'Sergiy',
        lastName: 'Melnyk',
        role: 'WORKER',
      },
    ];

    for (const emp of employeesData) {
      const existingEmp = await queryRunner.query(
        `SELECT id FROM users WHERE tenant_id = $1 AND email = $2 LIMIT 1`,
        [testTenantId, emp.email],
      );

      if (existingEmp.length === 0) {
        const hash = await bcrypt.hash(testPassword, BCRYPT_ROUNDS);
        await queryRunner.query(
          `INSERT INTO users (tenant_id, email, password_hash, first_name, last_name, role)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [testTenantId, emp.email, hash, emp.firstName, emp.lastName, emp.role],
        );
        console.log(`[Seed] ✓ Employee created: "${emp.email}" (role: ${emp.role})`);
      } else {
        console.log(`[Seed] Employee "${emp.email}" already exists.`);
      }
    }

    // ── Resolve user IDs for demo data ────────────────────────────────────────
    const [adminRow] = await queryRunner.query(
      `SELECT id FROM users WHERE tenant_id = $1 AND email = $2 LIMIT 1`,
      [testTenantId, warehouseAdminEmail],
    );
    const [managerRow] = await queryRunner.query(
      `SELECT id FROM users WHERE tenant_id = $1 AND email = $2 LIMIT 1`,
      [testTenantId, managerEmail],
    );
    const [workerRow] = await queryRunner.query(
      `SELECT id FROM users WHERE tenant_id = $1 AND email = $2 LIMIT 1`,
      [testTenantId, workerEmail],
    );
    const workerRows = await queryRunner.query(
      `SELECT id FROM users WHERE tenant_id = $1 AND role = 'WORKER' ORDER BY created_at`,
      [testTenantId],
    );
    const [analystRow] = await queryRunner.query(
      `SELECT id FROM users WHERE tenant_id = $1 AND email = $2 LIMIT 1`,
      [testTenantId, 'olena.analyst@blueprint.com'],
    );

    // ── Demo data: products, inventory, orders, tasks ─────────────────────────
    await seedDemoData(queryRunner, {
      tenantId: testTenantId,
      warehouseId,
      storageZoneId,
      userIds: {
        admin: adminRow.id,
        manager: managerRow.id,
        worker: workerRow.id,
        workers: workerRows.map((r: { id: string }) => r.id),
        analyst: analystRow?.id ?? managerRow.id,
      },
    });

    await queryRunner.commitTransaction();
    console.log('[Seed] ✓ Seed complete.');
  } catch (err) {
    await queryRunner.rollbackTransaction();
    console.error('[Seed] ✗ Error — rolled back:', err);
    throw err;
  } finally {
    await queryRunner.release();
    await AppDataSource.destroy();
  }
}

seed().catch((err) => {
  console.error('[Seed] Fatal:', err);
  process.exit(1);
});
