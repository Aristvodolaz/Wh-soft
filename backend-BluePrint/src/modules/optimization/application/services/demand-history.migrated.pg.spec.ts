import { randomUUID } from 'crypto';
import { resolve } from 'path';
import { DataSource } from 'typeorm';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import { trainingDemand } from '../../domain/forecasting/demand-history';
import { DemandHistoryService } from './demand-history.service';
import { ReplenishmentService } from './replenishment.service';

/** Loaded demand on the MIGRATED schema. Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings, a *_test database. */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('demand history (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  let history: DemandHistoryService;
  let replenishment: ReplenishmentService;
  const tenants: string[] = [];

  beforeAll(async () => {
    if (!process.env.ORDERS_PG_DATABASE?.endsWith('_test')) {
      throw new Error('ORDERS_PG_DATABASE must end with _test');
    }
    ds = new DataSource({
      type: 'postgres',
      host: process.env.ORDERS_PG_HOST,
      port: Number(process.env.ORDERS_PG_PORT),
      database: process.env.ORDERS_PG_DATABASE,
      username: process.env.ORDERS_PG_USER,
      password: process.env.ORDERS_PG_PASSWORD,
      extra: { options: '-c TimeZone=UTC' }, // CURRENT_DATE below is the day of the organization
      entities: [resolve(__dirname, '../../../../**/*.entity.ts')],
    });
    await ds.initialize();
    history = new DemandHistoryService(ds, new CommandScopeService(ds));
    replenishment = new ReplenishmentService(ds, history);
  }, 30000);

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    for (const id of tenants) {
      for (const table of [
        'demand_history',
        'inventory_movements',
        'inventory_items',
        'products',
      ]) {
        await ds.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [id]);
      }
      await ds.query(`DELETE FROM tenants WHERE id = $1`, [id]);
    }
    await ds.destroy();
  });

  async function world() {
    const w = {
      tenantId: randomUUID(),
      warehouseId: randomUUID(),
      productId: randomUUID(),
      itemId: randomUUID(),
    };
    tenants.push(w.tenantId);
    await ds.query(`INSERT INTO tenants (id, name, slug) VALUES ($1,'Demand',$2)`, [
      w.tenantId,
      `demand-${w.tenantId}`,
    ]);
    await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'W','W')`, [
      w.warehouseId,
      w.tenantId,
    ]);
    await ds.query(`INSERT INTO products (id, tenant_id, sku, name) VALUES ($1,$2,'S-1','Товар')`, [
      w.productId,
      w.tenantId,
    ]);
    await ds.query(
      `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, quantity) VALUES ($1,$2,$3,$4,20)`,
      [w.itemId, w.tenantId, w.warehouseId, w.productId],
    );
    return w;
  }
  const daysAgo = async (n: number): Promise<string> =>
    (await ds.query(`SELECT to_char(CURRENT_DATE - $1::int, 'YYYY-MM-DD') AS day`, [n]))[0].day;
  const file = async (qty: (n: number) => number, days = 90) => {
    const lines = ['sku;date;quantity'];
    for (let n = days - 1; n >= 0; n -= 1) lines.push(`S-1;${await daysAgo(n)};${qty(n)}`);
    return lines;
  };
  const send = (w: { tenantId: string; warehouseId: string }, lines: string[], dryRun = false) =>
    history.importCsv(w.tenantId, w.warehouseId, Buffer.from(lines.join('\n')), dryRun);

  it('checks first, saves on confirmation, survives a repeat and gives a new warehouse a forecast', async () => {
    const w = await world();
    const before = await replenishment.forecast(w.tenantId, w.warehouseId);
    expect(before.items[0]).toMatchObject({ avgDailyDemand: 0, needsReplenishment: false });

    const lines = await file((n) => (n === 40 ? 900 : 10));
    lines.push('NOPE;2026-01-01;1', `S-1;${await daysAgo(5)};2`);
    const preview = await send(w, lines, true);
    expect(preview).toMatchObject({
      saved: false,
      rows: 90,
      products: 1,
      errorCount: 1,
      outlierCount: 1,
    });
    expect(await history.summary(w.tenantId, w.warehouseId)).toMatchObject({ rows: 0, from: null });

    for (let i = 0; i < 2; i += 1)
      expect(await send(w, lines)).toMatchObject({ saved: true, rows: 90 });
    expect(await history.summary(w.tenantId, w.warehouseId)).toEqual({
      rows: 90,
      products: 1,
      from: await daysAgo(89),
      to: await daysAgo(0),
    });
    const [raw] = await ds.query(
      `SELECT MAX(quantity)::int AS max, SUM(quantity)::int AS sum FROM demand_history WHERE tenant_id = $1`,
      [w.tenantId],
    );
    expect(raw).toEqual({ max: 900, sum: 89 * 10 + 900 + 2 });

    const after = (await replenishment.forecast(w.tenantId, w.warehouseId)).items[0];
    expect(after.avgDailyDemand).toBeGreaterThan(8);
    expect(after.avgDailyDemand).toBeLessThan(14);

    await history.clear(w.tenantId, w.warehouseId);
    expect((await replenishment.forecast(w.tenantId, w.warehouseId)).items[0].avgDailyDemand).toBe(
      0,
    );
  });

  it('refuses a file with the sales of several warehouses instead of adding them up', async () => {
    const w = await world();
    const day = await daysAgo(3);
    const lines = (second: string) => [
      'sku;date;quantity;склад',
      `S-1;${day};5;Север`,
      `S-1;${day};7;${second}`,
    ];
    await expect(send(w, lines('Юг'))).rejects.toMatchObject({ status: 422 });
    expect(await history.summary(w.tenantId, w.warehouseId)).toMatchObject({ rows: 0 });
    expect(await send(w, lines('Север'))).toMatchObject({ saved: true, rows: 1 });
  });

  it('never counts a day twice when the system has its own shipment', async () => {
    const w = await world();
    await send(w, await file(() => 10));
    const loaded = await history.load(w.tenantId, w.warehouseId, 90);
    expect(loaded).toHaveLength(90);
    const own = [{ productId: w.productId, day: await daysAgo(3), qty: 25 }];
    const series = trainingDemand(own, loaded, await daysAgo(0), 90).series(w.productId);
    expect(series.slice(-4)).toEqual([10, 25, 10, 10]);
  });

  it('checks the accuracy right after a load of 180 days; the forecast still reads the last 90', async () => {
    const [short, long] = [await world(), await world()];
    const qty = (n: number) => (n <= 90 ? 10 + (n % 7) : 500);
    await send(short, await file(qty, 91));
    expect(await send(long, await file(qty, 180))).toMatchObject({ rows: 180, errorCount: 0 });
    const windows = async (w: typeof long) =>
      (await replenishment.accuracy(w.tenantId, w.warehouseId)).windows.length;
    expect([await windows(short), await windows(long)]).toEqual([0, 4]);
    const [a, b] = [short, long].map((w) => replenishment.forecast(w.tenantId, w.warehouseId));
    const { avgDailyDemand, model } = (await a).items[0];
    expect((await b).items[0]).toMatchObject({ avgDailyDemand, model });
  });

  it('keeps tenants apart', async () => {
    const [a, b] = [await world(), await world()];
    await send(a, await file(() => 1));
    expect((await history.summary(b.tenantId, b.warehouseId)).rows).toBe(0);
    await expect(
      send({ tenantId: b.tenantId, warehouseId: a.warehouseId }, ['sku,date,quantity']),
    ).rejects.toMatchObject({ status: 422 });
    await expect(history.clear(b.tenantId, a.warehouseId)).rejects.toMatchObject({ status: 422 });
    expect((await history.summary(a.tenantId, a.warehouseId)).rows).toBe(90);
  });
});
