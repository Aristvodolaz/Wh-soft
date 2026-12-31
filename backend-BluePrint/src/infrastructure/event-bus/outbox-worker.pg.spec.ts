import { randomUUID } from 'crypto';
import {
  claimAndApply,
  hashBody,
  purgeExpiredLedger,
  recoverExpiredLeases,
} from '../../modules/sync/application/services/sync-ledger';
import { enqueueEvent, eventsForTenant, latestCursor, readCommitted, Sql } from './event-outbox';
import { LEDGER_MAINTENANCE_LOCK } from './outbox-worker.service';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Client } = require('pg') as { Client: new (config: Record<string, unknown>) => PgClient };
interface PgClient {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

/**
 * R-07 against the real schema. Requires RUN_EVENTS_PG=1 and env from
 * `DB_NAME=inventum_r05_test node scripts/dev/run-with-env.cjs test -- ...`.
 * Every case runs in a transaction that is rolled back; nothing is committed.
 */
const APPROVED = ['inventum_r05_test'];
const describePg = process.env.RUN_EVENTS_PG === '1' ? describe : describe.skip;

describePg('outbox and sync-ledger maintenance (PostgreSQL)', () => {
  let a: PgClient;
  let b: PgClient;
  const sqlOf = (c: PgClient): Sql => ({ query: (t, p) => c.query(t, p).then((r) => r.rows) });
  const connect = async () => {
    const c = new Client({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
    });
    await c.connect();
    const who = await c.query('SELECT current_database() AS db');
    if (who.rows[0].db !== process.env.DB_NAME) throw new Error('connected to the wrong database');
    return c;
  };

  beforeAll(async () => {
    if (!APPROVED.includes(process.env.DB_NAME ?? '')) {
      throw new Error(`Refusing: DB_NAME must be one of ${APPROVED.join(', ')}`);
    }
    a = await connect();
    b = await connect();
  });

  afterAll(async () => {
    await a?.end();
    await b?.end();
  });

  /** Two fresh companies inside the open transaction of `c`. */
  async function twoTenants(c: PgClient): Promise<[string, string]> {
    const ids: string[] = [];
    for (const label of ['a', 'b']) {
      const id = randomUUID();
      await c.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, $2, $3)`, [
        id,
        `r07-${label}`,
        `r07-${label}-${id.slice(0, 8)}`,
      ]);
      ids.push(id);
    }
    return ids as [string, string];
  }

  async function inTx(c: PgClient, fn: () => Promise<void>) {
    await c.query('BEGIN');
    try {
      await fn();
    } finally {
      await c.query('ROLLBACK');
    }
  }

  const ledgerRow = (tenant: string, status: string, age: string, lease: string | null = null) =>
    a
      .query(
        `INSERT INTO sync_operations
         (tenant_id, op_id, device_id, user_id, type, status, body_hash, created_at, lease_until)
       VALUES ($1, $2, 'tsd', $3, 'INVENTORY_MOVE', $4, 'h', now() - $5::interval, now() - $6::interval)
       RETURNING op_id`,
        [tenant, randomUUID(), randomUUID(), status, age, lease],
      )
      .then((r) => String(r.rows[0].op_id));

  it('purges only expired finished rows of both companies and leaves everything else intact', async () => {
    await inTx(a, async () => {
      const [t1, t2] = await twoTenants(a);
      const oldA = await ledgerRow(t1, 'APPLIED', '100 days');
      const oldB = await ledgerRow(t2, 'REJECTED', '100 days');
      const youngA = await ledgerRow(t1, 'APPLIED', '1 day');
      const youngB = await ledgerRow(t2, 'APPLIED', '1 day');
      const stuckB = await ledgerRow(t2, 'PROCESSING', '100 days', '1 minute');
      const removed = await purgeExpiredLedger(sqlOf(a));
      expect(removed).toBeGreaterThanOrEqual(2);
      const left = await a.query(
        `SELECT op_id, tenant_id FROM sync_operations WHERE tenant_id = ANY($1) ORDER BY op_id`,
        [[t1, t2]],
      );
      expect(left.rows.map((r) => r.op_id).sort()).toEqual([youngA, youngB, stuckB].sort());
      expect(left.rows.map((r) => r.op_id)).not.toContain(oldA);
      expect(left.rows.map((r) => r.op_id)).not.toContain(oldB);
    });
  });

  it('respects the purge batch limit', async () => {
    await inTx(a, async () => {
      const [t1] = await twoTenants(a);
      for (let i = 0; i < 3; i += 1) await ledgerRow(t1, 'APPLIED', '200 days');
      expect(await purgeExpiredLedger(sqlOf(a), new Date(), 1)).toBe(1);
    });
  });

  it('counts expired leases across companies without changing any row', async () => {
    await inTx(a, async () => {
      const [t1, t2] = await twoTenants(a);
      await ledgerRow(t1, 'PROCESSING', '0 seconds', '5 minutes');
      await ledgerRow(t2, 'PROCESSING', '0 seconds', '5 minutes');
      const before = await a.query(
        `SELECT op_id, status, lease_until, response FROM sync_operations WHERE tenant_id = ANY($1) ORDER BY op_id`,
        [[t1, t2]],
      );
      const n = await recoverExpiredLeases(sqlOf(a));
      expect(typeof n).toBe('number');
      expect(n).toBeGreaterThanOrEqual(2);
      const after = await a.query(
        `SELECT op_id, status, lease_until, response FROM sync_operations WHERE tenant_id = ANY($1) ORDER BY op_id`,
        [[t1, t2]],
      );
      expect(after.rows).toEqual(before.rows);
    });
  });

  it('keeps the same op id independent per company and never applies it twice', async () => {
    await inTx(a, async () => {
      const [t1, t2] = await twoTenants(a);
      await a.query(`CREATE TEMP TABLE r07_moves (tenant_id uuid, op_id uuid) ON COMMIT DROP`);
      const opId = randomUUID();
      const user = randomUUID();
      const hash = hashBody({ type: 'INVENTORY_MOVE', occurredAt: 'x', payload: { q: 1 } });
      const apply = (tenantId: string) =>
        claimAndApply(
          sqlOf(a),
          {
            tenantId,
            opId,
            deviceId: 'tsd',
            userId: user,
            type: 'INVENTORY_MOVE',
            occurredAt: new Date().toISOString(),
            hash,
          },
          async () => {
            await a.query(`INSERT INTO r07_moves VALUES ($1, $2)`, [tenantId, opId]);
            return { ok: tenantId };
          },
        );
      expect((await apply(t1)).outcome).toBe('APPLIED');
      expect((await apply(t2)).outcome).toBe('APPLIED');
      const again = await apply(t1);
      expect(again.outcome).toBe('DUPLICATE');
      expect(again.result).toEqual({ ok: t1 });
      const moves = await a.query(
        `SELECT tenant_id, count(*)::int AS n FROM r07_moves GROUP BY tenant_id ORDER BY tenant_id`,
      );
      expect(moves.rows).toEqual([t1, t2].sort().map((t) => ({ tenant_id: t, n: 1 })));
    });
  });

  it('leaves no ledger row and no effect when the transaction is not confirmed', async () => {
    const opId = randomUUID();
    let tenant = '';
    await inTx(a, async () => {
      [tenant] = await twoTenants(a);
      await claimAndApply(
        sqlOf(a),
        {
          tenantId: tenant,
          opId,
          deviceId: 'tsd',
          userId: randomUUID(),
          type: 'INVENTORY_MOVE',
          occurredAt: new Date().toISOString(),
          hash: 'h',
        },
        async () => ({ ok: true }),
      );
      const inside = await a.query(
        `SELECT count(*)::int AS n FROM sync_operations WHERE op_id = $1`,
        [opId],
      );
      expect(inside.rows[0].n).toBe(1);
    });
    const outside = await b.query(
      `SELECT count(*)::int AS n FROM sync_operations WHERE op_id = $1`,
      [opId],
    );
    expect(outside.rows[0].n).toBe(0);
  });

  it('lets only one connection hold the maintenance lock', async () => {
    await a.query('BEGIN');
    await b.query('BEGIN');
    try {
      const lock = `SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok`;
      expect((await a.query(lock, [LEDGER_MAINTENANCE_LOCK])).rows[0].ok).toBe(true);
      expect((await b.query(lock, [LEDGER_MAINTENANCE_LOCK])).rows[0].ok).toBe(false);
    } finally {
      await a.query('ROLLBACK');
      await b.query('ROLLBACK');
    }
    await b.query('BEGIN');
    try {
      const lock = `SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok`;
      expect((await b.query(lock, [LEDGER_MAINTENANCE_LOCK])).rows[0].ok).toBe(true);
    } finally {
      await b.query('ROLLBACK');
    }
  });

  it('relays from the tail and hands each company only its own events', async () => {
    await inTx(a, async () => {
      const [t1, t2] = await twoTenants(a);
      const sql = sqlOf(a);
      const base = Date.now() + 365 * 86_400_000; // after any existing row, so the tail is ours
      const at = (s: number) => new Date(base + s * 1000).toISOString();
      await enqueueEvent(sql, {
        id: `r07|a1|${t1}`,
        tenantId: t1,
        type: 'x',
        aggregateId: 'g',
        payload: {},
        occurredAt: at(1),
      });
      const tail = await latestCursor(sql);
      expect(tail.id).toBe(`r07|a1|${t1}`);
      await enqueueEvent(sql, {
        id: `r07|a2|${t1}`,
        tenantId: t1,
        type: 'x',
        aggregateId: 'g',
        payload: {},
        occurredAt: at(2),
      });
      await enqueueEvent(sql, {
        id: `r07|b1|${t2}`,
        tenantId: t2,
        type: 'x',
        aggregateId: 'g',
        payload: {},
        occurredAt: at(3),
      });
      const fresh = await readCommitted(sql, tail, 10);
      expect(fresh.map((r) => r.id)).toEqual([`r07|a2|${t1}`, `r07|b1|${t2}`]);
      const mine = await eventsForTenant(sql, t1, { at: null, id: null }, 1000);
      expect(mine.every((e) => e.tenantId === t1)).toBe(true);
      expect(mine.map((e) => e.id)).toEqual([`r07|a1|${t1}`, `r07|a2|${t1}`]);
    });
  });
});
