import { randomUUID } from 'crypto';
import { ArgumentsHost } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { HttpExceptionFilter } from '../../../shared/filters/http-exception.filter';
import { PlanModule } from '../domain/plan';
import { SubscriptionStatus } from '../domain/subscription-state';
import { SubscriptionAdminService } from './subscription-admin.service';

// Needs a migrated database whose name ends with _test. Enabled by RUN_ORG_PG=1.
(process.env.RUN_ORG_PG === '1' ? describe : describe.skip)('plan limits on PostgreSQL', () => {
  let ds: DataSource;
  let service: SubscriptionAdminService;
  const actor = randomUUID();
  const tenants: string[] = [];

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
    }).initialize();
    service = new SubscriptionAdminService(ds, () => new Date());
  });

  afterAll(async () => {
    for (const t of tenants) {
      await ds.query(`DELETE FROM platform_audit_log WHERE target_tenant_id = $1`, [t]);
      for (const table of ['warehouses', 'users'])
        await ds.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [t]);
      await ds.query(`DELETE FROM tenants WHERE id = $1`, [t]);
    }
    await ds?.destroy();
  });

  const tenant = async () => {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO tenants (id, name, slug, subscription_status, activated_at, trial_started_at, trial_ends_at)
       VALUES ($1, 'Plan test', $2, 'TRIAL', now(), now(), now() + interval '30 days')`,
      [id, `plan-${id.slice(0, 8)}`],
    );
    tenants.push(id);
    return id;
  };
  const addUser = (t: string, active = true) =>
    ds.query(
      `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active)
       VALUES (gen_random_uuid(), $1, $2, 'x', 'A', 'B', 'WORKER', $3) RETURNING id`,
      [t, `${randomUUID()}@example.invalid`, active],
    );
  const addWarehouse = (t: string) =>
    ds.query(`INSERT INTO warehouses (tenant_id, name, code) VALUES ($1, 'W', $2)`, [
      t,
      randomUUID().slice(0, 8),
    ]);
  const activeUsers = async (t: string) =>
    (await ds.query(`SELECT count(*)::int n FROM users WHERE tenant_id = $1 AND is_active`, [t]))[0]
      .n;

  it('an organisation without an assigned plan is not limited by the old column defaults', async () => {
    const t = await tenant();
    for (let i = 0; i < 7; i++) await addUser(t);
    await addWarehouse(t);
    await addWarehouse(t);
    expect(await activeUsers(t)).toBe(7);
  });

  it('STARTER: 10 active users and one warehouse, also for concurrent inserts and reactivation', async () => {
    const [t, other] = [await tenant(), await tenant()];
    await service.assignPlan(actor, t, {
      plan: 'STARTER',
      modules: [PlanModule.SLOTTING],
      reason: 'test',
    });
    for (let i = 0; i < 9; i++) await addUser(t);
    const [{ id: blocked }] = await addUser(t, false);

    const results = await Promise.allSettled([addUser(t), addUser(t), addUser(t)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await activeUsers(t)).toBe(10);
    await expect(
      ds.query(`UPDATE users SET is_active = true WHERE id = $1`, [blocked]),
    ).rejects.toThrow('PLAN_USER_LIMIT');
    await addUser(other); // another organisation is not affected

    await addWarehouse(t);
    await expect(addWarehouse(t)).rejects.toThrow('PLAN_WAREHOUSE_LIMIT');
  });

  it('the database refusal reaches the client as 409 with a code, not as 500', async () => {
    const t = await tenant();
    await service.assignPlan(actor, t, { plan: 'BUSINESS', reason: 'test' });
    await addWarehouse(t);
    const error = await addWarehouse(t).catch((e) => e);
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    new HttpExceptionFilter().catch(error, {
      switchToHttp: () => ({
        getResponse: () => ({ status }),
        getRequest: () => ({ url: '/x', method: 'POST' }),
      }),
    } as unknown as ArgumentsHost);
    expect(status).toHaveBeenCalledWith(409);
    expect(json.mock.calls[0][0]).toMatchObject({
      code: 'PLAN_WAREHOUSE_LIMIT',
      details: { limit: 1 },
    });
  });

  it('upgrade lifts the limit, downgrade below the usage is refused, a repeated key changes nothing', async () => {
    const t = await tenant();
    await expect(
      service.changeStatus(actor, t, SubscriptionStatus.ACTIVE, 'no plan'),
    ).rejects.toThrow('assign a plan');
    const assigned = { plan: 'ENTERPRISE' as const, reason: 'test', key: 'plan-key-0001' };
    expect((await service.assignPlan(actor, t, assigned)).changed).toBe(true);
    expect((await service.assignPlan(actor, t, assigned)).changed).toBe(false);
    for (let i = 0; i < 11; i++) await addUser(t);
    await addWarehouse(t);
    await addWarehouse(t);
    await expect(service.assignPlan(actor, t, { plan: 'STARTER', reason: 'test' })).rejects.toThrow(
      'the plan allows',
    );
    expect(
      (await service.changeStatus(actor, t, SubscriptionStatus.ACTIVE, 'contract'))
        .subscriptionStatus,
    ).toBe('ACTIVE');
    expect(await service.card(t)).toMatchObject({
      plan: 'ENTERPRISE',
      maxUsers: null,
      planModules: null,
      userCount: 11,
      warehouseCount: 2,
    });
    expect((await service.history(t)).map((h: { operation: string }) => h.operation)).toEqual([
      'SUBSCRIPTION_STATUS_CHANGED',
      'PLAN_ASSIGNED',
    ]);
  });
});
