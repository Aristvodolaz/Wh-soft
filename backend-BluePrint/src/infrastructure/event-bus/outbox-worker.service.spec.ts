import { DataSource } from 'typeorm';
import { MetricsService } from '../metrics/metrics.service';
import { EventBusService } from './event-bus.service';
import { OutboxWorker, workerConfig, WorkerConfig } from './outbox-worker.service';

const CONFIG: WorkerConfig = {
  enabled: true,
  intervalMs: 1000,
  maintenanceMs: 60_000,
  batch: 50,
  maxBackoffMs: 8000,
};

const outboxRow = (id: string, tenantId: string, at: string) => ({
  id,
  tenantId,
  type: 'stock.moved',
  aggregateId: 'agg',
  payload: {},
  occurredAt: at,
});

/** Minimal DataSource double: an outbox log, a lock flag and a call log. */
function fakeDb(opts: { lock?: boolean; fail?: () => boolean } = {}) {
  const log: string[] = [];
  const outbox = [outboxRow('old', 'tenant-a', '2026-01-01T00:00:00.000Z')];
  const query = async (text: string, params: unknown[] = []) => {
    if (opts.fail?.()) throw new Error('db down');
    log.push(text.replace(/\s+/g, ' ').trim().slice(0, 40));
    if (text.includes('ORDER BY occurred_at DESC')) {
      const last = [...outbox].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))[0];
      return last ? [{ id: last.id, occurredAt: last.occurredAt }] : [];
    }
    if (text.includes('FROM domain_outbox')) {
      const [at, id, limit] = params as [string | null, string | null, number];
      return outbox
        .filter((r) => !at || r.occurredAt > at || (r.occurredAt === at && r.id > (id ?? '')))
        .slice(0, limit);
    }
    if (text.includes('pg_try_advisory_xact_lock')) return [{ ok: opts.lock ?? true }];
    if (text.includes('count(*)::int AS n FROM sync_operations')) return [{ n: 2 }];
    if (text.includes('WITH gone')) return [{ n: 3 }];
    return [];
  };
  const ds = {
    query,
    transaction: async (fn: (m: { query: typeof query }) => Promise<unknown>) => fn({ query }),
  } as unknown as DataSource;
  return { ds, log, outbox };
}

function socket(tenantId: string) {
  const got: string[] = [];
  return { tenantId, got, emit: (_e: string, p: { id: string }) => got.push(p.id) };
}

describe('OutboxWorker', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('is off under NODE_ENV=test unless explicitly enabled', () => {
    expect(workerConfig({ NODE_ENV: 'test' }).enabled).toBe(false);
    expect(workerConfig({ NODE_ENV: 'test', OUTBOX_WORKER_ENABLED: '1' }).enabled).toBe(true);
    expect(workerConfig({ NODE_ENV: 'production' }).enabled).toBe(true);
    expect(workerConfig({ NODE_ENV: 'production', OUTBOX_WORKER_ENABLED: '0' }).enabled).toBe(
      false,
    );
    expect(workerConfig({ OUTBOX_WORKER_BATCH: '999999' }).batch).toBe(1000);
  });

  it('does nothing when disabled', async () => {
    const { ds, log } = fakeDb();
    const worker = new OutboxWorker(ds, undefined, undefined, { ...CONFIG, enabled: false });
    worker.onModuleInit();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(log).toEqual([]);
  });

  it('relays new rows to the right tenant only, from the tail, skipping in-process ids', async () => {
    const { ds, outbox } = fakeDb();
    const bus = { publishedHere: (id: string) => id === 'local' } as unknown as EventBusService;
    const worker = new OutboxWorker(ds, bus, undefined, CONFIG);
    const a = socket('tenant-a');
    const b = socket('tenant-b');
    worker.attachClients(() => [a, b]);
    worker.onModuleInit();
    await jest.advanceTimersByTimeAsync(1000);
    expect(a.got).toEqual([]); // history before start is not replayed

    outbox.push(outboxRow('remote', 'tenant-a', '2026-01-02T00:00:00.000Z'));
    outbox.push(outboxRow('local', 'tenant-a', '2026-01-03T00:00:00.000Z'));
    outbox.push(outboxRow('b-only', 'tenant-b', '2026-01-04T00:00:00.000Z'));
    await jest.advanceTimersByTimeAsync(1000);
    expect(a.got).toEqual(['remote']);
    expect(b.got).toEqual(['b-only']);

    await jest.advanceTimersByTimeAsync(3000);
    expect(a.got).toEqual(['remote']); // cursor moved, nothing delivered twice
    await worker.onModuleDestroy();
  });

  it('runs ledger maintenance only while holding the advisory lock', async () => {
    const held = fakeDb({ lock: true });
    const metrics = new MetricsService();
    const w1 = new OutboxWorker(held.ds, undefined, metrics, CONFIG);
    w1.onModuleInit();
    await jest.advanceTimersByTimeAsync(1000);
    await w1.onModuleDestroy();
    expect(held.log.some((t) => t.startsWith('WITH gone'))).toBe(true);
    expect(metrics.renderText()).toContain('sync_ledger_purged_total 3');
    expect(metrics.renderText()).toContain('sync_ledger_expired_leases 2');

    const busy = fakeDb({ lock: false });
    const w2 = new OutboxWorker(busy.ds, undefined, undefined, CONFIG);
    w2.onModuleInit();
    await jest.advanceTimersByTimeAsync(1000);
    await w2.onModuleDestroy();
    expect(busy.log.some((t) => t.startsWith('WITH gone'))).toBe(false);
    expect(busy.log.some((t) => t.includes('sync_operations'))).toBe(false);
  });

  it('backs off exponentially on errors and resets after success', async () => {
    let failing = true;
    let calls = 0;
    const { ds } = fakeDb({
      fail: () => {
        calls += 1;
        return failing;
      },
    });
    const worker = new OutboxWorker(ds, undefined, undefined, CONFIG);
    worker.attachClients(() => []);
    worker.onModuleInit();
    await jest.advanceTimersByTimeAsync(1000); // tick 1 fails -> next in 2000
    expect(calls).toBe(1);
    await jest.advanceTimersByTimeAsync(1999);
    expect(calls).toBe(1);
    await jest.advanceTimersByTimeAsync(1); // tick 2 fails -> next in 4000
    expect(calls).toBe(2);
    await jest.advanceTimersByTimeAsync(4000); // tick 3 fails -> next in 8000 (cap)
    expect(calls).toBe(3);
    failing = false;
    await jest.advanceTimersByTimeAsync(8000); // tick 4 succeeds -> back to 1000
    const afterSuccess = calls;
    await jest.advanceTimersByTimeAsync(1000);
    expect(calls).toBeGreaterThan(afterSuccess);
    await worker.onModuleDestroy();
  });

  it('stops scheduling after onModuleDestroy', async () => {
    const { ds, log } = fakeDb();
    const worker = new OutboxWorker(ds, undefined, undefined, CONFIG);
    worker.onModuleInit();
    await jest.advanceTimersByTimeAsync(1000);
    await worker.onModuleDestroy();
    const seen = log.length;
    await jest.advanceTimersByTimeAsync(10_000);
    expect(log.length).toBe(seen);
    expect(jest.getTimerCount()).toBe(0);
  });
});
