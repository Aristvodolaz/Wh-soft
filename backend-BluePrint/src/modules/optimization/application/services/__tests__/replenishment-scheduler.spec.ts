import { ReplenishmentScheduler, REPLENISHMENT_AUTO_LOCK } from '../replenishment-scheduler';
import { replenishmentAutoConfig } from '../replenishment-settings';

type Row = { tenant_id: string; id: string; subscription_status?: string };

const active = (tenant_id: string, id: string, subscription_status = 'ACTIVE') => ({
  tenant_id,
  id,
  subscription_status,
  trial_ends_at: null,
  is_active: true,
  activated_at: new Date('2026-01-01'),
});

function build(lockOk: boolean, warehouses: Row[], generate: jest.Mock) {
  const calls: string[] = [];
  const runner = {
    connect: jest.fn(async () => undefined),
    release: jest.fn(async () => undefined),
    query: jest.fn(async (sql: string) => {
      calls.push(sql);
      if (sql.includes('pg_try_advisory_lock')) return [{ ok: lockOk }];
      if (sql.includes('FROM warehouses')) return warehouses;
      return [];
    }),
  };
  const dataSource = { createQueryRunner: () => runner } as never;
  const service = new ReplenishmentScheduler(dataSource, { generateTasks: generate } as never);
  return { service, calls, runner };
}

describe('replenishmentAutoConfig', () => {
  it('is off by default and enforces a one-minute floor on the interval', () => {
    expect(replenishmentAutoConfig({}).enabled).toBe(false);
    expect(replenishmentAutoConfig({ REPLENISHMENT_AUTO_ENABLED: '1' }).enabled).toBe(true);
    expect(replenishmentAutoConfig({ REPLENISHMENT_AUTO_INTERVAL_MS: '1000' }).intervalMs).toBe(
      15 * 60_000,
    );
    expect(replenishmentAutoConfig({ REPLENISHMENT_AUTO_INTERVAL_MS: '120000' }).intervalMs).toBe(
      120_000,
    );
  });
});

describe('ReplenishmentScheduler.tick', () => {
  it('runs generateTasks for every active warehouse and releases the lock', async () => {
    const generate = jest.fn(async () => ({ created: 2, skipped: 0, taskIds: [] }));
    const { service, calls, runner } = build(
      true,
      [active('t1', 'w1'), active('t2', 'w2')],
      generate,
    );

    await expect(service.tick()).resolves.toBe(4);

    expect(generate).toHaveBeenCalledWith('t1', 'w1');
    expect(generate).toHaveBeenCalledWith('t2', 'w2');
    expect(calls.some((c) => c.includes('is_active = true'))).toBe(true);
    expect(calls.some((c) => c.includes('pg_advisory_unlock'))).toBe(true);
    expect(runner.release).toHaveBeenCalled();
  });

  it('skips tenants without write access (suspended)', async () => {
    const generate = jest.fn(async () => ({ created: 1, skipped: 0, taskIds: [] }));
    const { service } = build(
      true,
      [active('t-ok', 'w1'), active('t-suspended', 'w2', 'SUSPENDED')],
      generate,
    );

    await expect(service.tick()).resolves.toBe(1);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate).toHaveBeenCalledWith('t-ok', 'w1');
  });

  it('does nothing when another replica holds the lock', async () => {
    const generate = jest.fn();
    const { service } = build(false, [active('t1', 'w1')], generate);

    await expect(service.tick()).resolves.toBeNull();
    expect(generate).not.toHaveBeenCalled();
  });

  it('keeps going when one warehouse fails', async () => {
    const generate = jest
      .fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ created: 1, skipped: 0, taskIds: [] });
    const { service } = build(true, [active('t1', 'bad'), active('t1', 'good')], generate);

    await expect(service.tick()).resolves.toBe(1);
    expect(generate).toHaveBeenCalledTimes(2);
  });

  it('uses one lock key shared by all replicas', () => {
    expect(REPLENISHMENT_AUTO_LOCK).toBe('inventum.replenishment_auto');
  });
});
