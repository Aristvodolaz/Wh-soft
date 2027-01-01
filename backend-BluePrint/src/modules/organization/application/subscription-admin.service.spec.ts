import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { SubscriptionStatus } from '../domain/subscription-state';
import { SubscriptionAdminService } from './subscription-admin.service';

const NOW = new Date('2027-01-31T12:00:00Z');
const ACTOR = '11111111-1111-4111-8111-111111111111';
const TENANT = '22222222-2222-4222-8222-222222222222';

type Row = Record<string, unknown>;
const tenant = (over: Row = {}): Row => ({
  is_active: true,
  activated_at: new Date('2027-01-01T00:00:00Z'),
  trial_ends_at: new Date('2027-04-01T00:00:00Z'),
  subscription_status: 'TRIAL',
  time_zone: 'UTC',
  plan: 'BUSINESS',
  plan_modules: null,
  plan_assigned_at: new Date('2027-01-15T00:00:00Z'),
  ...over,
});

function build(
  row: Row | null,
  extra: (sql: string, p: unknown[]) => unknown[] | undefined = () => undefined,
) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (sql.includes('FROM tenants WHERE id = $1 FOR UPDATE')) return row ? [row] : [];
    return extra(sql, params) ?? [];
  });
  const ds = { transaction: jest.fn(async (fn: (m: unknown) => unknown) => fn({ query })), query };
  const service = new SubscriptionAdminService(ds as never, () => NOW);
  const audits = () => calls.filter((c) => c.sql.includes('INSERT INTO platform_audit_log'));
  const updates = () => calls.filter((c) => c.sql.includes('UPDATE tenants'));
  return { service, calls, audits, updates };
}

describe('SubscriptionAdminService.changeStatus', () => {
  it.each([
    ['TRIAL', SubscriptionStatus.ACTIVE],
    ['TRIAL', SubscriptionStatus.READ_ONLY],
    ['ACTIVE', SubscriptionStatus.SUSPENDED],
    ['EXPIRED', SubscriptionStatus.ACTIVE],
  ])('%s -> %s writes the status and one audit row with old and new value', async (from, to) => {
    const { service, audits, updates } = build(tenant({ subscription_status: from }));
    const r = await service.changeStatus(ACTOR, TENANT, to, 'manual change', undefined);
    expect(r).toMatchObject({ changed: true, subscriptionStatus: to });
    expect(updates()).toHaveLength(1);
    expect(audits()).toHaveLength(1);
    const p = audits()[0].params;
    expect(p[0]).toBe(ACTOR);
    expect(p[2]).toBe('SUBSCRIPTION_STATUS_CHANGED');
    expect(JSON.parse(p[3] as string)).toEqual({ status: from });
    expect(JSON.parse(p[4] as string)).toMatchObject({ status: to });
    expect(p[5]).toBe('manual change');
  });

  it('a trial organisation cannot become commercial without a plan', async () => {
    const { service, updates } = build(tenant({ plan_assigned_at: null }));
    await expect(
      service.changeStatus(ACTOR, TENANT, SubscriptionStatus.ACTIVE, 'contract'),
    ).rejects.toThrow(ConflictException);
    expect(updates()).toHaveLength(0);
  });

  it('repeating the state already held changes and audits nothing', async () => {
    const { service, audits, updates } = build(tenant({ subscription_status: 'READ_ONLY' }));
    const r = await service.changeStatus(ACTOR, TENANT, SubscriptionStatus.READ_ONLY, 'again');
    expect(r.changed).toBe(false);
    expect(updates()).toHaveLength(0);
    expect(audits()).toHaveLength(0);
  });

  it('a seen idempotency key returns without writing', async () => {
    const { service, audits } = build(tenant({ subscription_status: 'TRIAL' }), (sql) =>
      sql.includes("new_values->>'idempotencyKey'")
        ? [{ operation: 'SUBSCRIPTION_STATUS_CHANGED' }]
        : undefined,
    );
    const r = await service.changeStatus(
      ACTOR,
      TENANT,
      SubscriptionStatus.ACTIVE,
      'retry',
      'key-12345678',
    );
    expect(r.changed).toBe(false);
    expect(audits()).toHaveLength(0);
  });

  it('a key used for another action is a conflict', async () => {
    const { service } = build(tenant(), (sql) =>
      sql.includes("new_values->>'idempotencyKey'") ? [{ operation: 'TRIAL_EXTENDED' }] : undefined,
    );
    await expect(
      service.changeStatus(ACTOR, TENANT, SubscriptionStatus.ACTIVE, 'x y z', 'key-12345678'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses a transition the state machine forbids', async () => {
    const { service, audits } = build(tenant({ subscription_status: 'PENDING' }));
    await expect(
      service.changeStatus(ACTOR, TENANT, SubscriptionStatus.ACTIVE, 'too early'),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(audits()).toHaveLength(0);
  });

  it('answers 404 for an unknown organisation', async () => {
    await expect(
      build(null).service.changeStatus(ACTOR, TENANT, SubscriptionStatus.ACTIVE, 'nope'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('reports the effective status: a lapsed TRIAL reads EXPIRED, stored status stays TRIAL', async () => {
    const { service } = build(tenant({ trial_ends_at: new Date('2027-01-01T00:00:00Z') }));
    const c = await service.resume(ACTOR, TENANT, 'noop');
    expect(c).toMatchObject({
      changed: false,
      subscriptionStatus: 'TRIAL',
      effectiveSubscriptionStatus: 'EXPIRED',
    });
  });
});

describe('SubscriptionAdminService.resume', () => {
  const prev = (status: string | null) => (sql: string) =>
    sql.includes('SELECT previous_values') ? (status ? [{ prev: status }] : []) : undefined;

  it('restores the status held before the block', async () => {
    const { service, audits, updates } = build(
      tenant({ subscription_status: 'SUSPENDED' }),
      prev('ACTIVE'),
    );
    const r = await service.resume(ACTOR, TENANT, 'paid');
    expect(r).toMatchObject({ changed: true, subscriptionStatus: 'ACTIVE' });
    expect(updates()[0].params).toEqual([TENANT, 'ACTIVE']);
    expect(audits()[0].params[2]).toBe('SUBSCRIPTION_RESUMED');
  });

  it('falls back to TRIAL when the history is gone and a trial exists', async () => {
    const { service } = build(tenant({ subscription_status: 'READ_ONLY' }), prev(null));
    expect((await service.resume(ACTOR, TENANT, 'back')).subscriptionStatus).toBe('TRIAL');
  });

  it('is a no-op on a status that is not blocked, and a conflict on EXPIRED or PENDING', async () => {
    const ok = build(tenant({ subscription_status: 'ACTIVE' }));
    expect((await ok.service.resume(ACTOR, TENANT, 'noop')).changed).toBe(false);
    await expect(
      build(tenant({ subscription_status: 'PENDING' })).service.resume(ACTOR, TENANT, 'noop'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses while the organisation itself is blocked', async () => {
    const { service } = build(tenant({ subscription_status: 'SUSPENDED', is_active: false }));
    await expect(service.resume(ACTOR, TENANT, 'noop')).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('SubscriptionAdminService.extendTrial', () => {
  const end = (b: ReturnType<typeof build>) => (b.updates()[0].params[1] as Date).toISOString();

  it.each([
    ['DAYS_7', '2027-04-08T00:00:00.000Z'],
    ['DAYS_14', '2027-04-15T00:00:00.000Z'],
    ['DAYS_30', '2027-05-01T00:00:00.000Z'],
    ['MONTH_1', '2027-05-01T00:00:00.000Z'],
    ['MONTH_3', '2027-07-01T00:00:00.000Z'],
  ] as const)('preset %s extends from the current end', async (preset, expected) => {
    const b = build(tenant());
    const r = await b.service.extendTrial(ACTOR, TENANT, { preset, reason: 'pilot extension' });
    expect(r).toMatchObject({ changed: true, subscriptionStatus: 'TRIAL' });
    expect(end(b)).toBe(expected);
    expect(b.audits()).toHaveLength(1);
    expect(JSON.parse(b.audits()[0].params[4] as string)).toMatchObject({
      preset,
      status: 'TRIAL',
    });
  });

  it('an explicit date sets the end and restores an EXPIRED subscription to TRIAL', async () => {
    const b = build(tenant({ subscription_status: 'EXPIRED' }));
    await b.service.extendTrial(ACTOR, TENANT, { until: '2027-06-15T00:00:00Z', reason: 'agreed' });
    expect(end(b)).toBe('2027-06-15T00:00:00.000Z');
    expect(JSON.parse(b.audits()[0].params[3] as string)).toMatchObject({ status: 'EXPIRED' });
  });

  it('a seen idempotency key does not extend twice', async () => {
    const b = build(tenant(), (sql) =>
      sql.includes("new_values->>'idempotencyKey'") ? [{ operation: 'TRIAL_EXTENDED' }] : undefined,
    );
    const r = await b.service.extendTrial(ACTOR, TENANT, {
      preset: 'DAYS_7',
      reason: 'retry',
      key: 'key-12345678',
    });
    expect(r.changed).toBe(false);
    expect(b.updates()).toHaveLength(0);
  });

  it.each([
    [{ reason: 'none given' }],
    [{ preset: 'DAYS_7', until: '2027-06-15T00:00:00Z', reason: 'both' }],
    [{ until: '2027-01-01T00:00:00Z', reason: 'past' }],
    [{ until: '2040-01-01T00:00:00Z', reason: 'too far' }],
    [{ until: '2027-03-31T00:00:00Z', reason: 'before the current end' }],
    [{ until: '2027-04-01T00:00:00Z', reason: 'the same end' }],
  ] as const)('rejects bad input %j with 400', async (input) => {
    const b = build(tenant());
    await expect(b.service.extendTrial(ACTOR, TENANT, input as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(b.audits()).toHaveLength(0);
  });

  it.each(['ACTIVE', 'READ_ONLY', 'SUSPENDED', 'PENDING'])(
    'refuses to extend the trial of a %s subscription',
    async (status) => {
      const b = build(tenant({ subscription_status: status }));
      await expect(
        b.service.extendTrial(ACTOR, TENANT, { preset: 'DAYS_7', reason: 'no way' }),
      ).rejects.toBeInstanceOf(ConflictException);
    },
  );

  it('refuses an organisation that was never activated', async () => {
    const b = build(tenant({ activated_at: null }));
    await expect(
      b.service.extendTrial(ACTOR, TENANT, { preset: 'DAYS_7', reason: 'no way' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});

describe('SubscriptionAdminService.changeTimeZone', () => {
  it('stores the zone with an audit row, and does nothing when it is already set', async () => {
    const { service, audits, updates } = build(tenant());
    expect(await service.changeTimeZone(ACTOR, TENANT, 'UTC', 'same')).toMatchObject({
      changed: false,
    });
    expect(updates()).toHaveLength(0);

    await service.changeTimeZone(ACTOR, TENANT, 'Europe/Moscow', 'client in Moscow');
    expect(updates()[0].params).toEqual([TENANT, 'Europe/Moscow']);
    const p = audits()[0].params;
    expect(p[2]).toBe('TIME_ZONE_CHANGED');
    expect(JSON.parse(p[3] as string)).toEqual({ timeZone: 'UTC' });
    expect(JSON.parse(p[4] as string)).toEqual({ timeZone: 'Europe/Moscow' });
  });
});

describe('SubscriptionAdminService reads', () => {
  it('card exposes stored and effective status', async () => {
    const { service, calls } = build(null);
    (calls as unknown[]).length = 0;
    const ds = {
      query: jest.fn().mockResolvedValue([
        {
          id: TENANT,
          subscriptionStatus: 'TRIAL',
          isActive: true,
          activatedAt: new Date(),
          trialEndsAt: new Date('2027-01-01T00:00:00Z'),
        },
      ]),
    };
    const s = new SubscriptionAdminService(ds as never, () => NOW);
    expect(await s.card(TENANT)).toMatchObject({
      subscriptionStatus: 'TRIAL',
      effectiveSubscriptionStatus: 'EXPIRED',
    });
    expect(service).toBeDefined();
  });

  it('history asks only for subscription operations (no invitation e-mails)', async () => {
    const ds = { query: jest.fn().mockResolvedValue([]) };
    await new SubscriptionAdminService(ds as never, () => NOW).history(TENANT);
    const ops = ds.query.mock.calls[0][1][1] as string[];
    expect(ops).toContain('TRIAL_EXTENDED');
    expect(ops).not.toContain('ORG_ADMIN_INVITED');
  });
});

describe('SubscriptionAdminService.assignPlan', () => {
  const usage = (users: number, warehouses: number) => (sql: string) =>
    sql.includes('FROM users WHERE tenant_id') ? [{ users, warehouses }] : undefined;

  it('STARTER stores its limits and the chosen modules, with an audit row', async () => {
    const { service, updates, audits } = build(tenant(), usage(3, 1));
    await service.assignPlan(ACTOR, TENANT, {
      plan: 'STARTER',
      modules: ['SLOTTING', 'LOADING'] as never,
      reason: 'contract 1',
    });
    expect(updates()[0].params.slice(1, 5)).toEqual(['STARTER', 10, 1, '["LOADING","SLOTTING"]']);
    expect(audits()[0].params[2]).toBe('PLAN_ASSIGNED');
  });

  it('refuses a third module on STARTER and a plan smaller than the current usage', async () => {
    const modules = ['SLOTTING', 'LOADING', 'WORKFORCE'] as never;
    await expect(
      build(tenant()).service.assignPlan(ACTOR, TENANT, {
        plan: 'STARTER',
        modules,
        reason: 'x x',
      }),
    ).rejects.toThrow(BadRequestException);
    const { service, updates } = build(tenant(), usage(11, 1));
    await expect(
      service.assignPlan(ACTOR, TENANT, { plan: 'STARTER', reason: 'x x' }),
    ).rejects.toThrow(ConflictException);
    expect(updates()).toHaveLength(0);
  });

  it('ENTERPRISE has no limits and every module', async () => {
    const { service, updates } = build(tenant(), usage(500, 20));
    await service.assignPlan(ACTOR, TENANT, { plan: 'ENTERPRISE', reason: 'contract 2' });
    expect(updates()[0].params.slice(1, 5)).toEqual(['ENTERPRISE', null, null, null]);
  });
});
