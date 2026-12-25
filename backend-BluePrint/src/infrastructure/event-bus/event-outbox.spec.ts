import { mayReceive } from './event-outbox';
import {
  deliverToTenant,
  enqueueEvent,
  eventsForTenant,
  OutboxRow,
  relayOnce,
  Sql,
} from './event-outbox';

class Log {
  private committed: OutboxRow[] = [];
  private draft: OutboxRow[] | null = null;

  sql(inTx = false): Sql {
    return {
      query: async (text, params = []) => this.query(text, params, inTx),
    };
  }

  async transaction(fn: (sql: Sql) => Promise<void>): Promise<void> {
    this.draft = this.committed.map((row) => ({ ...row, payload: { ...row.payload } }));
    try {
      await fn(this.sql(true));
      this.committed = this.draft;
      this.draft = null;
    } catch (error) {
      this.draft = null;
      throw error;
    }
  }

  private query(text: string, params: unknown[], inTx: boolean): unknown[] {
    const target = inTx ? this.draft : this.committed;
    if (!target) return [];
    if (text.includes('INSERT INTO domain_outbox')) {
      const row: OutboxRow = {
        id: String(params[0]),
        tenantId: String(params[1]),
        type: String(params[2]),
        aggregateId: String(params[3]),
        payload: JSON.parse(String(params[4])) as Record<string, unknown>,
        occurredAt: String(params[5]),
      };
      if (!target.some((item) => item.id === row.id)) target.push(row);
      return [];
    }
    const tenantScoped = text.includes('tenant_id = $1');
    const list = tenantScoped ? target.filter((row) => row.tenantId === params[0]) : target;
    const at = (tenantScoped ? params[1] : params[0]) as string | null;
    const id = (tenantScoped ? params[2] : params[1]) as string | null;
    const limit = Number(tenantScoped ? params[3] : params[2]);
    return list
      .filter((row) => !at || row.occurredAt > at || (row.occurredAt === at && row.id > (id ?? '')))
      .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id))
      .slice(0, limit);
  }
}

const row = (id: string, tenantId: string, at: string): OutboxRow => ({
  id,
  tenantId,
  type: 'order.shipped',
  aggregateId: 'order-1',
  payload: { warehouseId: 'wh-1' },
  occurredAt: at,
});

function socket(tenantId: string) {
  const events: Array<{ event: string; payload: unknown }> = [];
  return {
    tenantId,
    events,
    emit(event: string, payload: unknown) {
      events.push({ event, payload });
    },
  };
}

describe('domain outbox delivery', () => {
  it('lets replica B deliver a committed event and hides it from the other tenant', async () => {
    const log = new Log();
    await log.transaction(async (sql) => {
      await enqueueEvent(sql, row('b-event', 'tenant-a', '2026-06-01T00:00:01.000Z'));
    });
    const mine = socket('tenant-a');
    const other = socket('tenant-b');
    const cursor = await relayOnce(log.sql(), [mine, other], { at: null, id: null });
    expect(mine.events).toHaveLength(1);
    expect(mine.events[0].payload).toMatchObject({
      id: 'b-event',
      tenantId: 'tenant-a',
      type: 'order.shipped',
    });
    expect(other.events).toEqual([]);
    const again = await relayOnce(log.sql(), [mine, other], cursor);
    expect(again).toEqual(cursor);
    expect(mine.events).toHaveLength(1);
  });

  it('does not deliver an event whose transaction rolled back', async () => {
    const log = new Log();
    await expect(
      log.transaction(async (sql) => {
        await enqueueEvent(sql, row('gone', 'tenant-a', '2026-06-01T00:00:01.000Z'));
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');
    const mine = socket('tenant-a');
    await relayOnce(log.sql(), [mine], { at: null, id: null });
    expect(mine.events).toEqual([]);
  });

  it('returns only the missed events for the reconnecting tenant', async () => {
    const log = new Log();
    await log.transaction(async (sql) => {
      await enqueueEvent(sql, row('a1', 'tenant-a', '2026-06-01T00:00:01.000Z'));
      await enqueueEvent(sql, row('a2', 'tenant-a', '2026-06-01T00:00:02.000Z'));
      await enqueueEvent(sql, row('b1', 'tenant-b', '2026-06-01T00:00:03.000Z'));
    });
    const first = await eventsForTenant(log.sql(), 'tenant-a', { at: null, id: null });
    expect(first.map((event) => event.id)).toEqual(['a1', 'a2']);
    const missed = await eventsForTenant(log.sql(), 'tenant-a', {
      at: first[0].timestamp,
      id: first[0].id,
    });
    expect(missed.map((event) => event.id)).toEqual(['a2']);
    expect(deliverToTenant([socket('tenant-b')], row('a2', 'tenant-a', first[1].timestamp))).toBe(
      0,
    );
  });
});

describe('mayReceive', () => {
  const event = (payload: Record<string, unknown>) => ({ tenantId: 't1', payload });

  it('keeps events inside the organisation and inside the allowed warehouses', () => {
    expect(mayReceive({ tenantId: 't1' }, event({}))).toBe(true);
    expect(mayReceive({ tenantId: 't1', readWarehouses: null }, event({}))).toBe(true);
    expect(mayReceive({ tenantId: 't2' }, event({}))).toBe(false);
    expect(mayReceive({}, event({}))).toBe(false);
    expect(
      mayReceive({ tenantId: 't1', readWarehouses: ['w1'] }, event({ warehouseId: 'w1' })),
    ).toBe(true);
    expect(
      mayReceive({ tenantId: 't1', readWarehouses: ['w1'] }, event({ warehouseId: 'w2' })),
    ).toBe(false);
    expect(mayReceive({ tenantId: 't1', readWarehouses: ['w1'] }, event({}))).toBe(false);
    expect(mayReceive({ tenantId: 't1', readWarehouses: [] }, event({ warehouseId: 'w1' }))).toBe(
      false,
    );
  });
});
