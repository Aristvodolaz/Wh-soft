import { spawnSync } from 'child_process';
import { randomUUID } from 'crypto';
import { mkdtempSync, readFileSync, readdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { QueryRunner } from 'typeorm';
import { OrderPickShipmentReconcile1710000000025 } from '../migrations/1710000000025-OrderPickShipmentReconcile';
import { OrderReconciliationDiagnostics1710000000030 } from '../migrations/1710000000030-OrderReconciliationDiagnostics';
import { collectPre025Diagnostics, exitCodeFor, Pre025Report, Query } from './pre-025-diagnostics';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Client } = require('pg') as { Client: new (config: Record<string, unknown>) => PgClient };
interface PgClient {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}

/**
 * Pre-025 diagnostics and migrations 025/030 against a real PostgreSQL database.
 * Requires RUN_PRE025_PG=1 and env from `node scripts/dev/run-with-env.cjs test --` with DB_NAME set to
 * an owner-approved database. Fixture cases run inside a transaction that is rolled back.
 */
const APPROVED = ['inventum_r05_test', 'inventum_r05_upgrade_test'];
const describeIfPg = process.env.RUN_PRE025_PG === '1' ? describe : describe.skip;
const BACKEND = resolve(__dirname, '../../../..');
const SNAPSHOT_TABLES = [
  'order_picks',
  'order_shipments',
  'inventory_items',
  'inventory_movements',
  'order_reconciliation_diagnostics',
  'typeorm_migrations',
];

describeIfPg('pre-025 diagnostics (PostgreSQL)', () => {
  let client: PgClient;
  const q: Query = (sql, params) => client.query(sql, params).then((r) => r.rows);
  const runner = { query: q } as unknown as QueryRunner;

  beforeAll(async () => {
    if (!APPROVED.includes(process.env.DB_NAME ?? '')) {
      throw new Error(`Refusing: DB_NAME must be one of ${APPROVED.join(', ')}`);
    }
    client = new Client({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
    });
    await client.connect();
  });

  afterAll(async () => {
    if (client) await client.end();
  });

  async function snapshot(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const t of SNAPSHOT_TABLES) {
      const [r] = await q(
        `SELECT md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM ${t} x`,
      );
      out[t] = r.h;
    }
    return out;
  }

  async function inTx(work: () => Promise<void>): Promise<void> {
    await client.query('BEGIN');
    try {
      await work();
    } finally {
      await client.query('ROLLBACK');
    }
  }

  /** A tenant with one warehouse, product and inventory item. */
  async function tenant(): Promise<{ id: string; wh: string; product: string; inv: string }> {
    const id = randomUUID();
    const wh = randomUUID();
    const product = randomUUID();
    const inv = randomUUID();
    await q(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'T', $2)`, [id, `t-${id}`]);
    await q(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1, $2, 'WH', 'W1')`, [
      wh,
      id,
    ]);
    await q(`INSERT INTO products (id, tenant_id, sku, name) VALUES ($1, $2, 'SKU', 'P')`, [
      product,
      id,
    ]);
    await q(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id) VALUES ($1, $2, $3, $4)`,
      [inv, id, wh, product],
    );
    return { id, wh, product, inv };
  }

  /** An order with picks [quantity, shipped] (in creation order) and shipments [deducted]. */
  async function order(
    t: { id: string; wh: string; product: string; inv: string },
    picks: Array<[number, number]>,
    shipments: number[],
  ): Promise<{ orderId: string; pickIds: string[] }> {
    const orderId = randomUUID();
    const item = randomUUID();
    await q(
      `INSERT INTO orders (id, tenant_id, warehouse_id, order_number) VALUES ($1, $2, $3, $4)`,
      [orderId, t.id, t.wh, `O-${orderId.slice(0, 8)}`],
    );
    await q(
      `INSERT INTO order_items (id, tenant_id, order_id, product_id, requested_quantity) VALUES ($1, $2, $3, $4, 1000)`,
      [item, t.id, orderId, t.product],
    );
    const pickIds: string[] = [];
    for (const [i, [quantity, shipped]] of picks.entries()) {
      const id = randomUUID();
      pickIds.push(id);
      await q(
        `INSERT INTO order_picks (id, tenant_id, order_id, order_item_id, inventory_item_id, quantity, shipped_quantity, barcode, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'SKU', now() - make_interval(mins => $8))`,
        [id, t.id, orderId, item, t.inv, quantity, shipped, 100 - i],
      );
    }
    for (const deducted of shipments) {
      await q(
        `INSERT INTO order_shipments (id, tenant_id, order_id, deducted, partial) VALUES ($1, $2, $3, $4, false)`,
        [randomUUID(), t.id, orderId, deducted],
      );
    }
    return { orderId, pickIds };
  }

  const find = (r: Pre025Report, orderId: string) => r.orders.find((o) => o.order_id === orderId);
  const shippedOf = async (orderId: string): Promise<number[]> =>
    (
      await q(
        `SELECT shipped_quantity FROM order_picks WHERE order_id = $1 ORDER BY created_at, id`,
        [orderId],
      )
    ).map((r) => r.shipped_quantity);

  it('does not report consistent shipments (full and not yet shipped)', () =>
    inTx(async () => {
      const t = await tenant();
      const full = await order(t, [[40, 40]], [40]);
      const none = await order(t, [[10, 0]], []);
      const r = await collectPre025Diagnostics(q);
      expect(find(r, full.orderId)).toBeUndefined();
      expect(find(r, none.orderId)).toBeUndefined();
    }));

  it('flags shipped > 0 without order_shipments as critical and keeps the original value (025 would write 0)', () =>
    inTx(async () => {
      const t = await tenant();
      const o = await order(t, [[40, 40]], []);
      const r = await collectPre025Diagnostics(q);
      const f = find(r, o.orderId)!;
      expect(f).toMatchObject({
        reason: 'missing_shipments_with_shipped',
        critical: true,
        shipped: 40,
        deducted: 0,
        shipment_rows: 0,
      });
      expect(f.picks).toEqual([
        expect.objectContaining({ id: o.pickIds[0], shipped_quantity: 40, projected_025: 0 }),
      ]);
      expect(exitCodeFor(r)).toBe(2);
    }));

  it('flags shipped more than picked (025 refuses) as critical with no projection', () =>
    inTx(async () => {
      const t = await tenant();
      const o = await order(t, [[10, 10]], [15]);
      const f = find(await collectPre025Diagnostics(q), o.orderId)!;
      expect(f).toMatchObject({
        reason: 'shipped_more_than_picked',
        critical: true,
        picked: 10,
        deducted: 15,
      });
      expect(f.picks[0].projected_025).toBeNull();
    }));

  it('reports a quantity mismatch as non-critical with the 025 allocation in pick order', () =>
    inTx(async () => {
      const t = await tenant();
      const o = await order(
        t,
        [
          [30, 30],
          [20, 20],
        ],
        [35],
      );
      const r = await collectPre025Diagnostics(q);
      const f = find(r, o.orderId)!;
      expect(f).toMatchObject({
        reason: 'shipped_differs_from_deducted',
        critical: false,
        picked: 50,
        shipped: 50,
        deducted: 35,
      });
      expect(f.picks.map((p) => [p.shipped_quantity, p.projected_025])).toEqual([
        [30, 30],
        [20, 5],
      ]);
    }));

  it('handles partial shipments: consistent partial is not reported, inconsistent partial is projected', () =>
    inTx(async () => {
      const t = await tenant();
      const ok = await order(t, [[40, 25]], [10, 15]);
      const bad = await order(
        t,
        [
          [10, 10],
          [10, 0],
        ],
        [15],
      );
      const r = await collectPre025Diagnostics(q);
      expect(find(r, ok.orderId)).toBeUndefined();
      expect(find(r, bad.orderId)!.picks.map((p) => p.projected_025)).toEqual([10, 5]);
      expect(find(r, bad.orderId)!.critical).toBe(false);
    }));

  it('keeps companies apart: each finding carries its own tenant, consistent tenants are not reported', () =>
    inTx(async () => {
      const a = await tenant();
      const b = await tenant();
      const c = await tenant();
      const oa = await order(a, [[5, 5]], [5]);
      const ob = await order(b, [[5, 5]], []);
      const oc = await order(c, [[8, 8]], [3]);
      const r = await collectPre025Diagnostics(q);
      expect(find(r, oa.orderId)).toBeUndefined();
      expect(find(r, ob.orderId)!.tenant_id).toBe(b.id);
      expect(find(r, oc.orderId)!.tenant_id).toBe(c.id);
      for (const f of r.orders) {
        const owners = await q(
          `SELECT DISTINCT tenant_id FROM order_picks WHERE id = ANY($1::uuid[])`,
          [f.picks.map((p) => p.id)],
        );
        expect(owners.every((o) => o.tenant_id === f.tenant_id)).toBe(true);
      }
    }));

  it('is idempotent and writes nothing: two runs give the same findings and the snapshot is unchanged', () =>
    inTx(async () => {
      const t = await tenant();
      await order(t, [[40, 40]], []);
      await order(
        t,
        [
          [30, 30],
          [20, 20],
        ],
        [35],
      );
      const before = await snapshot();
      const first = await collectPre025Diagnostics(q, new Date(0));
      const second = await collectPre025Diagnostics(q, new Date(0));
      expect(second).toEqual(first);
      expect(await snapshot()).toEqual(before);
    }));

  it('030 journals the original values, 025 writes exactly the projection, a re-run changes nothing, stock is untouched', () =>
    inTx(async () => {
      const t = await tenant();
      const o = await order(
        t,
        [
          [30, 30],
          [20, 20],
        ],
        [35],
      );
      const projected = find(await collectPre025Diagnostics(q), o.orderId)!.picks.map(
        (p) => p.projected_025,
      );
      const stock = async () => {
        const s = await snapshot();
        return [s.order_shipments, s.inventory_items, s.inventory_movements];
      };
      const stockBefore = await stock();

      await new OrderReconciliationDiagnostics1710000000030().up(runner);
      const journal = await q(
        `SELECT source, picked_total, shipped_total, deducted_total, details->>'reason' AS reason
         FROM order_reconciliation_diagnostics WHERE order_id = $1`,
        [o.orderId],
      );
      expect(journal).toEqual([
        {
          source: '030_detect',
          picked_total: 50,
          shipped_total: 50,
          deducted_total: 35,
          reason: 'shipped_differs_from_deducted',
        },
      ]);

      await new OrderPickShipmentReconcile1710000000025().up(runner);
      expect(await shippedOf(o.orderId)).toEqual(projected);
      const after025 = await snapshot();

      await new OrderPickShipmentReconcile1710000000025().up(runner);
      expect(await snapshot()).toEqual(after025);
      expect(await stock()).toEqual(stockBefore);
      expect(find(await collectPre025Diagnostics(q), o.orderId)).toBeUndefined();
    }));

  it('shows the loss the report prevents: 025 zeroes shipped without shipments, the report still holds 40', () =>
    inTx(async () => {
      const t = await tenant();
      const o = await order(t, [[40, 40]], []);
      const report = await collectPre025Diagnostics(q);
      await new OrderPickShipmentReconcile1710000000025().up(runner);
      expect(await shippedOf(o.orderId)).toEqual([0]);
      expect(find(report, o.orderId)!.picks[0].shipped_quantity).toBe(40);
    }));

  it('025 refuses a shipped-more-than-picked order and changes nothing', () =>
    inTx(async () => {
      const t = await tenant();
      const o = await order(t, [[10, 10]], [15]);
      const before = await snapshot();
      await expect(new OrderPickShipmentReconcile1710000000025().up(runner)).rejects.toThrow(
        /shipped more than was picked/,
      );
      expect(await shippedOf(o.orderId)).toEqual([10]);
      expect(await snapshot()).toEqual(before);
    }));

  it('CLI: runs read-only against the database, writes a JSON report and exits with the matching code', async () => {
    const before = await snapshot();
    const dir = mkdtempSync(join(tmpdir(), 'pre025-'));
    const out = join(dir, 'report.json');
    const res = spawnSync(
      `npx ts-node -r tsconfig-paths/register src/infrastructure/database/scripts/pre-025-diagnostics.ts --out "${out}"`,
      { cwd: BACKEND, env: process.env, shell: true, encoding: 'utf8' },
    );
    const report: Pre025Report = JSON.parse(readFileSync(out, 'utf8'));
    expect(report.database).toBe(process.env.DB_NAME);
    expect(res.status).toBe(exitCodeFor(report));
    expect(await snapshot()).toEqual(before);
  }, 180_000);

  it('re-running the migration chain is a no-op on a fully migrated database', async () => {
    const files = readdirSync(resolve(__dirname, '../migrations')).filter((f) =>
      f.endsWith('.ts'),
    ).length;
    const [{ n }] = await q(`SELECT COUNT(*)::int AS n FROM typeorm_migrations`);
    expect(n).toBe(files); // precondition: nothing pending, so migration:run must not change data
    const before = await snapshot();
    const res = spawnSync('npm run migration:run', {
      cwd: BACKEND,
      env: process.env,
      shell: true,
      encoding: 'utf8',
    });
    expect(res.status).toBe(0);
    expect(res.stdout).toMatch(/No migrations are pending/);
    expect(await snapshot()).toEqual(before);
  }, 180_000);
});
