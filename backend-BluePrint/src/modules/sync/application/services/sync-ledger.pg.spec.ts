import { AppException } from '../../../../shared/exceptions/app.exception';
import { claimAndApply, hashBody, purgeExpiredLedger, recoverExpiredLeases } from './sync-ledger';
import { Sql } from '../../../inventory/application/services/stock-move';

interface PgClient {
  connect(): Promise<void>;
  query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
  end(): Promise<void>;
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Client } = require('pg') as { Client: new (config: object) => PgClient };

/** Isolated test database only. Settings come from the environment; there are no defaults. */
const REQUIRED_PG_ENV = [
  'STOCK_PG_PORT',
  'STOCK_PG_DATABASE',
  'STOCK_PG_USER',
  'STOCK_PG_PASSWORD',
] as const;
if (process.env.RUN_STOCK_PG === '1') {
  for (const key of REQUIRED_PG_ENV) {
    if (!process.env[key]) throw new Error(`${key} is required when RUN_STOCK_PG=1`);
  }
  if (!process.env.STOCK_PG_DATABASE!.endsWith('_test')) {
    throw new Error('STOCK_PG_DATABASE must be a test database (name ends with _test)');
  }
}
const DB = {
  host: '127.0.0.1',
  port: Number(process.env.STOCK_PG_PORT),
  database: process.env.STOCK_PG_DATABASE!,
  user: process.env.STOCK_PG_USER!,
  password: process.env.STOCK_PG_PASSWORD!,
};

const TENANT = '00000000-0000-4000-8000-000000000131';
const USER = '00000000-0000-4000-8000-000000000132';
const OTHER = '00000000-0000-4000-8000-000000000133';

function sqlOf(client: PgClient): Sql {
  return {
    async query(text, params) {
      const result = await client.query(text, params);
      return result.rows;
    },
  };
}

const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('postgres sync ledger', () => {
  let admin: PgClient | null = null;

  beforeAll(async () => {
    if (!DB.database.endsWith('_test')) throw new Error('refusing a non-test database');
    const client = new Client({ ...DB, connectionTimeoutMillis: 3000 });
    await client.connect();
    const who = await client.query('SELECT current_database() AS db');
    if (who.rows[0].db !== DB.database) throw new Error(`connected to ${String(who.rows[0].db)}`);
    admin = client;
    await admin.query('DROP SCHEMA IF EXISTS bp13 CASCADE');
    await admin.query('CREATE SCHEMA bp13');
    await admin.query('SET search_path TO bp13');
    await admin.query(`CREATE TABLE sync_operations (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL,
      op_id uuid NOT NULL,
      device_id varchar(100) NOT NULL,
      user_id uuid NOT NULL,
      type varchar(50) NOT NULL,
      status varchar(20) NOT NULL DEFAULT 'PROCESSING',
      response jsonb,
      client_created_at timestamptz,
      body_hash varchar(64),
      lease_until timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (tenant_id, op_id)
    )`);
    await admin.query(`CREATE TABLE movements (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      op_id uuid NOT NULL
    )`);
  });

  afterAll(async () => {
    await admin?.end();
  });

  function input(opId: string, payload: { quantity: number }) {
    return {
      tenantId: TENANT,
      opId,
      deviceId: 'tsd-1',
      userId: USER,
      type: 'INVENTORY_MOVE',
      occurredAt: new Date().toISOString(),
      hash: hashBody({ type: 'INVENTORY_MOVE', occurredAt: '2020-01-01T00:00:00.000Z', payload }),
    };
  }

  async function withClient<T>(fn: (client: PgClient) => Promise<T>): Promise<T> {
    const client = new Client(DB);
    await client.connect();
    try {
      await client.query('SET search_path TO bp13');
      return await fn(client);
    } finally {
      await client.end();
    }
  }

  async function committed(
    opId: string,
    payload: { quantity: number },
    crash?: 'before' | 'after',
  ) {
    return withClient(async (client) => {
      await client.query('BEGIN');
      try {
        const result = await claimAndApply(sqlOf(client), input(opId, payload), async () => {
          if (crash === 'before') throw new Error('crash before effect');
          await client.query(`INSERT INTO movements (op_id) VALUES ($1)`, [opId]);
          if (crash === 'after') throw new Error('crash after effect');
          return { id: opId };
        });
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    });
  }

  async function movementCount(opId: string): Promise<number> {
    return withClient(async (client) => {
      const result = await client.query(
        `SELECT count(*)::int AS n FROM movements WHERE op_id = $1`,
        [opId],
      );
      return Number(result.rows[0].n);
    });
  }

  it('does not keep a movement when the crash is before or after the effect', async () => {
    const before = '00000000-0000-4000-8000-000000000201';
    await expect(committed(before, { quantity: 1 }, 'before')).rejects.toThrow(
      'crash before effect',
    );
    expect(await movementCount(before)).toBe(0);
    const applied = await committed(before, { quantity: 1 });
    expect(applied.outcome).toBe('APPLIED');
    expect(await movementCount(before)).toBe(1);

    const after = '00000000-0000-4000-8000-000000000202';
    await expect(committed(after, { quantity: 1 }, 'after')).rejects.toThrow('crash after effect');
    expect(await movementCount(after)).toBe(0);
    expect((await committed(after, { quantity: 1 })).outcome).toBe('APPLIED');
    expect(await movementCount(after)).toBe(1);
  });

  it('returns the stored result when the response was lost', async () => {
    const opId = '00000000-0000-4000-8000-000000000203';
    expect((await committed(opId, { quantity: 2 })).outcome).toBe('APPLIED');
    const again = await committed(opId, { quantity: 2 });
    expect(again.outcome).toBe('DUPLICATE');
    expect(again.result).toEqual({ id: opId });
    expect(await movementCount(opId)).toBe(1);
  });

  it('applies one movement when two connections repeat the same op id', async () => {
    const opId = '00000000-0000-4000-8000-000000000204';
    const payload = { quantity: 3 };
    const run = () =>
      withClient(async (client) => {
        await client.query('BEGIN');
        try {
          const result = await claimAndApply(sqlOf(client), input(opId, payload), async () => {
            await client.query(`INSERT INTO movements (op_id) VALUES ($1)`, [opId]);
            return { id: opId };
          });
          await client.query('COMMIT');
          return result.outcome;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        }
      });
    const outcomes = (await Promise.all([run(), run()])).sort();
    expect(outcomes).toEqual(['APPLIED', 'DUPLICATE']);
    expect(await movementCount(opId)).toBe(1);
  });

  it('rejects the same op id with a different payload', async () => {
    const opId = '00000000-0000-4000-8000-000000000205';
    await committed(opId, { quantity: 4 });
    const conflict = await committed(opId, { quantity: 9 });
    expect(conflict).toMatchObject({ outcome: 'REJECTED', error: { code: 'CONFLICT' } });
    expect(await movementCount(opId)).toBe(1);
  });

  it('finishes an expired PROCESSING row instead of leaving it in flight', async () => {
    const opId = '00000000-0000-4000-8000-000000000206';
    const body = input(opId, { quantity: 5 });
    await withClient(async (client) => {
      await client.query(
        `INSERT INTO sync_operations
           (tenant_id, op_id, device_id, user_id, type, status, body_hash, lease_until)
         VALUES ($1, $2, 'tsd-1', $3, 'INVENTORY_MOVE', 'PROCESSING', $4, now() - interval '1 minute')`,
        [TENANT, opId, USER, body.hash],
      );
      expect(await recoverExpiredLeases(sqlOf(client))).toBeGreaterThan(0);
    });
    const taken = await committed(opId, { quantity: 5 });
    expect(taken.outcome).toBe('APPLIED');
    expect(await movementCount(opId)).toBe(1);
    expect((await committed(opId, { quantity: 5 })).outcome).toBe('DUPLICATE');
  });

  it('keeps a live lease in flight and a business error stored', async () => {
    const live = '00000000-0000-4000-8000-000000000207';
    const body = input(live, { quantity: 6 });
    await withClient(async (client) => {
      await client.query(
        `INSERT INTO sync_operations
           (tenant_id, op_id, device_id, user_id, type, status, body_hash, lease_until)
         VALUES ($1, $2, 'tsd-1', $3, 'INVENTORY_MOVE', 'PROCESSING', $4, now() + interval '1 hour')`,
        [TENANT, live, USER, body.hash],
      );
    });
    const held = await committed(live, { quantity: 6 });
    expect(held.outcome).toBe('IN_FLIGHT');
    expect(await movementCount(live)).toBe(0);

    const refused = '00000000-0000-4000-8000-000000000208';
    const business = await withClient(async (client) => {
      await client.query('BEGIN');
      const result = await claimAndApply(
        sqlOf(client),
        input(refused, { quantity: 1 }),
        async () => {
          throw AppException.unprocessable('Insufficient available stock');
        },
      );
      await client.query('COMMIT');
      return result;
    });
    expect(business).toMatchObject({
      outcome: 'REJECTED',
      error: { code: 'UNPROCESSABLE_ENTITY' },
    });
    const remembered = await committed(refused, { quantity: 1 });
    expect(remembered.outcome).toBe('REJECTED');
    expect(await movementCount(refused)).toBe(0);

    const guard = await withClient(async (client) => {
      await client.query('BEGIN');
      const result = await claimAndApply(
        sqlOf(client),
        input('00000000-0000-4000-8000-000000000250', { quantity: 1 }),
        async () => {
          await client.query(
            `DO $$ BEGIN RAISE EXCEPTION 'Товар не помещается' USING ERRCODE = 'IV002'; END $$`,
          );
        },
      );
      await client.query('COMMIT');
      return result;
    });
    expect(guard).toMatchObject({
      outcome: 'REJECTED',
      error: { message: 'Товар не помещается' },
    });

    const foreign = await withClient(async (client) => {
      await client.query('BEGIN');
      const result = await claimAndApply(
        sqlOf(client),
        { ...input(refused, { quantity: 1 }), userId: OTHER },
        async () => ({ id: 'nope' }),
      );
      await client.query('COMMIT');
      return result;
    });
    expect(foreign).toMatchObject({ outcome: 'REJECTED', error: { code: 'CONFLICT' } });
  });

  it('keeps a young finished row and drops one older than the retention window', async () => {
    const young = '00000000-0000-4000-8000-000000000209';
    const old = '00000000-0000-4000-8000-000000000210';
    const stuck = '00000000-0000-4000-8000-000000000211';
    await withClient(async (client) => {
      await client.query(
        `INSERT INTO sync_operations
           (tenant_id, op_id, device_id, user_id, type, status, body_hash, created_at)
         VALUES
           ($1, $2, 'tsd-1', $4, 'INVENTORY_MOVE', 'APPLIED', 'a', now() - interval '1 day'),
           ($1, $3, 'tsd-1', $4, 'INVENTORY_MOVE', 'APPLIED', 'b', now() - interval '100 days'),
           ($1, $5, 'tsd-1', $4, 'INVENTORY_MOVE', 'PROCESSING', 'c', now() - interval '100 days')`,
        [TENANT, young, old, USER, stuck],
      );
      const removed = await purgeExpiredLedger(sqlOf(client));
      expect(removed).toBe(1);
      const left = await client.query(`SELECT op_id FROM sync_operations WHERE op_id = ANY($1)`, [
        [young, old, stuck],
      ]);
      const ids = left.rows.map((row) => row.op_id).sort();
      expect(ids).toEqual([young, stuck].sort());
    });
  });
});
