import { generateKeyPairSync, randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { EmployeesService } from '../../employees/application/employees.service';
import { JwtPayload } from '../../../shared/decorators/current-user.decorator';
import { License, licenseTerms, signLicense } from '../domain/license';
import { AssignablePlan, PlanModule } from '../domain/plan';
import { SubscriptionStatus } from '../domain/subscription-state';
import { LicenseService, SYSTEM_ACTOR } from './license.service';
import { SubscriptionAdminService } from './subscription-admin.service';

// Needs a migrated database whose name ends with _test. Enabled by RUN_ORG_PG=1.
(process.env.RUN_ORG_PG === '1' ? describe : describe.skip)('licences on PostgreSQL', () => {
  const actor = randomUUID();
  const tenants: string[] = [];
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  let ds: DataSource;
  let clock: Date;
  let service: LicenseService;
  let admin: SubscriptionAdminService;

  beforeAll(async () => {
    const database = process.env.ORDERS_PG_DATABASE ?? '';
    if (!database.endsWith('_test')) throw new Error('Database name must end with _test');
    ds = await new DataSource({
      type: 'postgres',
      host: process.env.ORDERS_PG_HOST,
      port: Number(process.env.ORDERS_PG_PORT),
      database,
      username: process.env.ORDERS_PG_USER,
      password: process.env.ORDERS_PG_PASSWORD,
      extra: { options: '-c app.system=on' },
    }).initialize();
    service = new LicenseService(ds, () => clock, [pem]);
    admin = new SubscriptionAdminService(ds, () => clock);
  });

  beforeEach(() => {
    clock = new Date('2027-03-01T12:00:00.000Z');
  });
  afterEach(() => {
    delete process.env.LICENSE_REQUIRED;
  });

  afterAll(async () => {
    for (const t of tenants) {
      for (const table of ['employee_admin_audit', 'employee_warehouses', 'users', 'warehouses'])
        await ds.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [t]).catch(() => undefined);
      await ds.query(`DELETE FROM platform_audit_log WHERE target_tenant_id = $1`, [t]);
      await ds.query(`DELETE FROM tenants WHERE id = $1`, [t]);
    }
    await ds?.destroy();
  });

  const tenant = async (profile = 'WMS') => {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO tenants (id, name, slug, operational_profile, subscription_status, activated_at, trial_started_at, trial_ends_at)
       VALUES ($1, 'Licence test', $2, $3, 'TRIAL', '2027-02-01T00:00:00Z', '2027-02-01T00:00:00Z', '2027-03-03T00:00:00Z')`,
      [id, `lic-${id.slice(0, 8)}`, profile],
    );
    tenants.push(id);
    return id;
  };
  const addUser = async (t: string, role = 'WORKER') => {
    const [{ id }] = await ds.query(
      `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active)
       VALUES (gen_random_uuid(), $1, $2, 'x', 'A', 'B', $3, true) RETURNING id`,
      [t, `${randomUUID()}@example.invalid`, role],
    );
    return id as string;
  };
  const addWarehouse = async (t: string) => {
    const [{ id }] = await ds.query(
      `INSERT INTO warehouses (tenant_id, name, code) VALUES ($1, 'W', $2) RETURNING id`,
      [t, randomUUID().slice(0, 8)],
    );
    return id as string;
  };
  const issue = (organizationId: string, plan: AssignablePlan, over: Partial<License> = {}) =>
    signLicense(
      {
        id: randomUUID(),
        organizationId,
        organizationName: 'ООО «Пример»',
        ...licenseTerms(plan, plan === 'STARTER' ? { modules: [PlanModule.SLOTTING] } : {}),
        issuedAt: '2027-03-01T00:00:00.000Z',
        expiresAt: '2028-03-01T00:00:00.000Z',
        ...over,
      },
      privateKey,
    );
  const status = async (t: string) => (await admin.card(t)).effectiveSubscriptionStatus;
  const operations = async (t: string) =>
    (await admin.history(t)).map((h: { operation: string }) => h.operation);

  it('activates offline, once, and applies the plan, modules, limits and end date', async () => {
    const t = await tenant();
    const text = issue(t, 'STARTER');
    expect(await service.activate(actor, t, text, 'договор 1')).toMatchObject({
      changed: true,
      maxUsers: 10,
      maxWarehouses: 1,
      overLimit: false,
    });
    expect(await admin.card(t)).toMatchObject({
      plan: 'STARTER',
      planModules: ['SLOTTING'],
      effectiveSubscriptionStatus: 'ACTIVE',
    });
    expect((await service.activate(actor, t, text, 'повтор')).changed).toBe(false);
    expect(await operations(t)).toEqual(['LICENSE_ACTIVATED']);
    expect((await service.status(t)).licenses).toMatchObject([{ valid: true, plan: 'STARTER' }]);
  });

  it('two administrators installing the same licence at once leave one history row', async () => {
    const t = await tenant();
    const text = issue(t, 'BUSINESS');
    const results = await Promise.all(
      [1, 2, 3].map(() => service.activate(actor, t, text, 'одновременно')),
    );
    expect(results.filter((r) => r.changed)).toHaveLength(1);
    expect(await operations(t)).toEqual(['LICENSE_ACTIVATED']);
  });

  it('refuses a copy for another organisation, a foreign signature, a past end and a wrong clock', async () => {
    const [t, other] = [await tenant(), await tenant()];
    const refused = (text: string, code: string, s = service) =>
      expect(s.activate(actor, t, text, 'x')).rejects.toMatchObject({ code });
    await refused(issue(other, 'BUSINESS'), 'LICENSE_OTHER_ORGANIZATION');
    const foreign = generateKeyPairSync('ed25519').publicKey.export({
      type: 'spki',
      format: 'pem',
    });
    await refused(
      issue(t, 'BUSINESS'),
      'LICENSE_INVALID',
      new LicenseService(ds, () => clock, [foreign.toString()]),
    );
    await refused(issue(t, 'BUSINESS'), 'LICENSE_NO_KEY', new LicenseService(ds, () => clock, []));
    const over = { issuedAt: '2027-01-01T00:00:00.000Z', expiresAt: '2027-02-01T00:00:00.000Z' };
    await refused(issue(t, 'BUSINESS', over), 'LICENSE_EXPIRED');
    clock = new Date('2026-12-01T00:00:00Z');
    await refused(issue(t, 'BUSINESS'), 'LICENSE_CLOCK');
    expect(await operations(t)).toEqual([]);
  });

  it('the end leads to reading only, survives a clock turned back, and a new licence continues work', async () => {
    const t = await tenant();
    const old = issue(t, 'BUSINESS');
    await service.activate(actor, t, old, 'договор');
    clock = new Date('2028-03-01T00:00:00.000Z');
    expect(await status(t)).toBe('EXPIRED'); // at once, before any background check
    await service.checkAll();
    clock = new Date('2027-06-01T00:00:00.000Z');
    await service.checkAll();
    expect(await status(t)).toBe('EXPIRED');
    await expect(service.activate(actor, t, old, 'ещё раз')).rejects.toMatchObject({
      code: 'LICENSE_EXPIRED',
    });
    // None of the manual ways goes around the licence.
    const code = { code: 'LICENSE_REQUIRED' };
    await expect(
      admin.changeStatus(actor, t, SubscriptionStatus.ACTIVE, 'вручную'),
    ).rejects.toMatchObject(code);
    await expect(
      admin.extendTrial(actor, t, { preset: 'MONTH_3', reason: 'вручную' }),
    ).rejects.toMatchObject(code);
    await expect(
      admin.assignPlan(actor, t, { plan: 'ENTERPRISE', reason: 'вручную' }),
    ).rejects.toMatchObject(code);

    clock = new Date('2028-03-05T00:00:00.000Z');
    const renewed = issue(t, 'BUSINESS', {
      issuedAt: '2028-03-04T00:00:00.000Z',
      expiresAt: null,
    });
    await service.activate(actor, t, renewed, 'продление');
    expect(await status(t)).toBe('ACTIVE');
    await expect(service.activate(actor, t, old, 'старая')).rejects.toMatchObject({
      code: 'LICENSE_SUPERSEDED',
    });
    expect(await operations(t)).toEqual([
      'LICENSE_RENEWED',
      'LICENSE_EXPIRED',
      'LICENSE_ACTIVATED',
    ]);
    const [expired] = await ds.query(
      `SELECT actor_user_id FROM platform_audit_log WHERE target_tenant_id = $1 AND operation = 'LICENSE_EXPIRED'`,
      [t],
    );
    expect(expired.actor_user_id).toBe(SYSTEM_ACTOR);
    expect((await service.status(t)).licenses).toHaveLength(2);
  });

  it('a pause and its end keep the licence; a licence does not lift an administrative block', async () => {
    const t = await tenant();
    await service.activate(actor, t, issue(t, 'BUSINESS'), 'договор');
    await admin.changeStatus(actor, t, SubscriptionStatus.SUSPENDED, 'не оплачено');
    await expect(
      service.activate(
        actor,
        t,
        issue(t, 'BUSINESS', { issuedAt: '2027-03-01T01:00:00.000Z' }),
        'новая',
      ),
    ).rejects.toMatchObject({ code: 'LICENSE_ORGANIZATION_STATE' });
    await admin.resume(actor, t, 'оплачено');
    expect(await status(t)).toBe('ACTIVE');
  });

  it('restores the terms edited in the database and stops on a damaged licence', async () => {
    const t = await tenant();
    await service.activate(actor, t, issue(t, 'STARTER'), 'договор');
    await ds.query(
      `UPDATE tenants SET max_users = NULL, plan_modules = NULL, license_ends_at = NULL WHERE id = $1`,
      [t],
    );
    await service.checkAll();
    await service.checkAll();
    expect(await admin.card(t)).toMatchObject({ maxUsers: 10, planModules: ['SLOTTING'] });
    expect(await operations(t)).toEqual(['LICENSE_RESTORED', 'LICENSE_ACTIVATED']);
    await ds.query(`UPDATE organization_licenses SET license = 'x' WHERE tenant_id = $1`, [t]);
    await service.checkAll();
    expect(await status(t)).toBe('EXPIRED');
  });

  it('usage above the licence keeps working, only new users and warehouses are refused', async () => {
    const t = await tenant();
    const first = await addUser(t);
    for (let i = 0; i < 11; i++) await addUser(t);
    await addWarehouse(t);
    const second = await addWarehouse(t);
    expect(await service.activate(actor, t, issue(t, 'STARTER'), 'договор')).toMatchObject({
      overLimit: true,
      users: 12,
      warehouses: 2,
    });
    await ds.query(`UPDATE users SET first_name = 'C', is_active = true WHERE id = $1`, [first]);
    await ds.query(`UPDATE warehouses SET name = 'W2' WHERE id = $1`, [second]);
    await expect(addUser(t)).rejects.toThrow('PLAN_USER_LIMIT');
    await expect(addWarehouse(t)).rejects.toThrow('PLAN_WAREHOUSE_LIMIT');
    expect(await admin.card(t)).toMatchObject({ userCount: 12, warehouseCount: 2 });
  });

  it('two employees created at once for the last place: one is created, the other gets the limit', async () => {
    const t = await tenant();
    const boss = await addUser(t, 'SUPER_ADMIN');
    const warehouseId = await addWarehouse(t);
    await service.activate(actor, t, issue(t, 'STARTER'), 'договор');
    for (let i = 0; i < 8; i++) await addUser(t);
    const employees = new EmployeesService(ds);
    const create = () =>
      employees.create({ sub: boss, tenantId: t, read_warehouses: null } as JwtPayload, {
        email: `${randomUUID()}@example.invalid`,
        password: 'Synthetic-Passw0rd!',
        firstName: 'A',
        lastName: 'B',
        role: 'WORKER',
        warehouseId,
      });
    const results = await Promise.allSettled([create(), create()]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'IV001' },
    });
    expect((await admin.card(t)).userCount).toBe(10);
  });

  it('LICENSE_REQUIRED: the trial runs as before, but nothing is granted by hand', async () => {
    process.env.LICENSE_REQUIRED = 'true';
    const t = await tenant('MICRO');
    expect(await status(t)).toBe('TRIAL');
    const code = { code: 'LICENSE_REQUIRED' };
    await expect(
      admin.extendTrial(actor, t, { preset: 'DAYS_7', reason: 'вручную' }),
    ).rejects.toMatchObject(code);
    await expect(
      admin.assignPlan(actor, t, { plan: 'BUSINESS', reason: 'вручную' }),
    ).rejects.toMatchObject(code);
    await expect(
      admin.changeStatus(actor, t, SubscriptionStatus.ACTIVE, 'вручную'),
    ).rejects.toMatchObject(code);
    clock = new Date('2027-04-01T00:00:00Z');
    expect(await status(t)).toBe('EXPIRED');
    await service.activate(actor, t, issue(t, 'BUSINESS'), 'договор');
    expect(await status(t)).toBe('ACTIVE');
  });
});
