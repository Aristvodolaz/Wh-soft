import { randomUUID } from 'crypto';
import { plainToInstance } from 'class-transformer';
import { resolve } from 'path';
import { DataSource } from 'typeorm';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import { MovementType } from '../../domain/entities/inventory-movement.entity';
import { Product } from '../../domain/entities/product.entity';
import { ProductRepository } from '../../infrastructure/repositories/product.repository';
import { CreateProductDto } from '../dto/create-product.dto';
import { MoveInventoryDto } from '../dto/move-inventory.dto';
import { recordInbound } from './inbound-stock';
import { InventoryService } from './inventory.service';

/**
 * POST /inventory/move and a repeated product import on the MIGRATED schema.
 * Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings, database name ending in _test.
 */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('stock moves (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  let inventory: InventoryService;
  const tenants: string[] = [];

  beforeAll(async () => {
    const need = ['HOST', 'PORT', 'DATABASE', 'USER', 'PASSWORD'].map((n) => `ORDERS_PG_${n}`);
    const missing = need.filter((n) => !process.env[n]);
    if (missing.length) throw new Error(`Set ${missing.join(', ')}`);
    if (!process.env.ORDERS_PG_DATABASE!.endsWith('_test'))
      throw new Error('Database name must end with _test');
    ds = new DataSource({
      type: 'postgres',
      host: process.env.ORDERS_PG_HOST,
      port: Number(process.env.ORDERS_PG_PORT),
      database: process.env.ORDERS_PG_DATABASE,
      username: process.env.ORDERS_PG_USER,
      password: process.env.ORDERS_PG_PASSWORD,
      entities: [resolve(__dirname, '../../../../**/*.entity.ts')],
    });
    await ds.initialize();
    inventory = new InventoryService(
      new ProductRepository(ds.getRepository(Product)),
      {} as never,
      {} as never,
      ds,
      { publish: jest.fn() } as never,
      new CommandScopeService(ds),
    );
  }, 30000);

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    for (const id of tenants) {
      for (const table of ['inventory_movements', 'inventory_items', 'products'])
        await ds.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [id]);
      await ds.query(`DELETE FROM tenants WHERE id = $1`, [id]);
    }
    await ds.destroy();
  });

  async function world() {
    const w = {
      tenantId: randomUUID(),
      userId: randomUUID(),
      warehouseId: randomUUID(),
      productId: randomUUID(),
      a: randomUUID(),
      b: randomUUID(),
      c: randomUUID(),
    };
    const zoneId = randomUUID();
    await ds.query(`INSERT INTO tenants (id, name, slug) VALUES ($1,'Move',$2)`, [
      w.tenantId,
      `move-${w.tenantId}`,
    ]);
    tenants.push(w.tenantId);
    await ds.query(
      `INSERT INTO users (id, tenant_id, first_name, last_name, email, role) VALUES ($1,$2,'M','V',$3,'MANAGER')`,
      [w.userId, w.tenantId, `move-${w.userId}@example.invalid`],
    );
    await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'WH','WH')`, [
      w.warehouseId,
      w.tenantId,
    ]);
    await ds.query(
      `INSERT INTO zones (id, tenant_id, warehouse_id, name, code, type) VALUES ($1,$2,$3,'Z','Z','STORAGE')`,
      [zoneId, w.tenantId, w.warehouseId],
    );
    for (const code of ['a', 'b', 'c'] as const)
      await ds.query(
        `INSERT INTO cells (id, tenant_id, warehouse_id, zone_id, code) VALUES ($1,$2,$3,$4,$5)`,
        [w[code], w.tenantId, w.warehouseId, zoneId, code],
      );
    await ds.query(`INSERT INTO products (id, tenant_id, sku, name) VALUES ($1,$2,'SKU','P')`, [
      w.productId,
      w.tenantId,
    ]);
    return w;
  }
  type World = Awaited<ReturnType<typeof world>>;

  /** Opening stock with its movement, so that the journal explains every unit. */
  async function receive(w: World, cellId: string, quantity: number, lotNumber: string | null) {
    await ds.transaction((m) =>
      recordInbound(
        { query: (text, params) => m.query(text, params) },
        { ...w, cellId, quantity, lotNumber, performedBy: w.userId, reference: null, notes: null },
      ),
    );
    const [row] = await ds.query(
      `SELECT id FROM inventory_items WHERE tenant_id = $1 AND cell_id = $2 AND lot_number IS NOT DISTINCT FROM $3`,
      [w.tenantId, cellId, lotNumber],
    );
    return row.id as string;
  }

  const move = (
    w: World,
    inventoryItemId: string,
    toCellId: string,
    quantity: number,
    over: Partial<MoveInventoryDto> = {},
  ) =>
    inventory.move(w.tenantId, w.userId, {
      warehouseId: w.warehouseId,
      inventoryItemId,
      toCellId,
      quantity,
      type: MovementType.TRANSFER,
      ...over,
    });

  /** «cell/lot» → units, by the stock rows. */
  const stock = async (w: World): Promise<Record<string, number>> =>
    byKey(
      await ds.query(
        `SELECT c.code || '/' || COALESCE(i.lot_number, '-') AS key, SUM(i.quantity)::int AS n
         FROM inventory_items i JOIN cells c ON c.id = i.cell_id WHERE i.tenant_id = $1
         GROUP BY 1 HAVING SUM(i.quantity) <> 0`,
        [w.tenantId],
      ),
    );

  /** The same by the journal: everything that came into a cell minus everything that left it. */
  const journal = async (w: World): Promise<Record<string, number>> =>
    byKey(
      await ds.query(
        `SELECT c.code || '/' || COALESCE(d.lot_number, '-') AS key, SUM(d.n)::int AS n
         FROM (SELECT to_cell_id AS cell_id, lot_number, quantity AS n FROM inventory_movements WHERE tenant_id = $1
               UNION ALL
               SELECT from_cell_id, lot_number, -quantity FROM inventory_movements WHERE tenant_id = $1) d
         JOIN cells c ON c.id = d.cell_id GROUP BY 1 HAVING SUM(d.n) <> 0`,
        [w.tenantId],
      ),
    );

  const byKey = (rows: Array<{ key: string; n: number }>) =>
    Object.fromEntries(rows.map((row) => [row.key, row.n]));

  async function expectStock(w: World, expected: Record<string, number>) {
    expect(await stock(w)).toEqual(expected);
    expect(await journal(w)).toEqual(expected);
  }

  it('moves a part of a row and never mixes lots', async () => {
    const w = await world();
    const l1 = await receive(w, w.a, 10, 'L1');
    const l2 = await receive(w, w.a, 5, 'L2');
    await move(w, l1, w.b, 4);
    await move(w, l2, w.b, 2);
    await move(w, l1, w.b, 1);
    await expectStock(w, { 'a/L1': 5, 'b/L1': 5, 'a/L2': 3, 'b/L2': 2 });
  });

  it('leaves the reserve in its cell and refuses more than is free, writing nothing', async () => {
    const w = await world();
    const item = await receive(w, w.a, 10, 'L1');
    await ds.query(`UPDATE inventory_items SET reserved_quantity = 7 WHERE id = $1`, [item]);
    await expect(move(w, item, w.b, 4)).rejects.toThrow(/Requested: 4, Available: 3/);
    await expectStock(w, { 'a/L1': 10 });
    await move(w, item, w.b, 3);
    await expectStock(w, { 'a/L1': 7, 'b/L1': 3 });
    await expect(move(w, item, w.b, 1)).rejects.toThrow(/Requested: 1, Available: 0/);
  });

  it('a repeat of one command moves the part once', async () => {
    const w = await world();
    const item = await receive(w, w.a, 10, 'L1');
    const commandId = randomUUID();
    await Promise.all([move(w, item, w.b, 4, { commandId }), move(w, item, w.b, 4, { commandId })]);
    await expect(move(w, item, w.b, 5, { commandId })).rejects.toThrow(/already used/);
    await expectStock(w, { 'a/L1': 6, 'b/L1': 4 });
  });

  it('two moves at once: both pass while there is enough, one is refused when there is not', async () => {
    const w = await world();
    const item = await receive(w, w.a, 10, 'L1');
    await Promise.all([move(w, item, w.b, 2), move(w, item, w.b, 2)]);
    await expectStock(w, { 'a/L1': 6, 'b/L1': 4 });

    const results = await Promise.allSettled([move(w, item, w.b, 4), move(w, item, w.c, 4)]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const after = await stock(w);
    expect(after['a/L1']).toBe(2);
    expect(Object.values(after).reduce((sum, n) => sum + n, 0)).toBe(10);
    expect(await journal(w)).toEqual(after);
  });

  it('two moves towards each other keep the sums', async () => {
    const w = await world();
    const inA = await receive(w, w.a, 10, 'L1');
    const inB = await receive(w, w.b, 10, 'L1');
    await Promise.all([
      move(w, inA, w.b, 3),
      move(w, inB, w.a, 4),
      move(w, inA, w.b, 2),
      move(w, inB, w.a, 2),
    ]);
    await expectStock(w, { 'a/L1': 11, 'b/L1': 9 });
  });

  /**
   * CURRENT BEHAVIOUR, WAITS FOR THE OWNER'S DECISION (W12.3). Not a rule to protect: when the owner
   * answers, this test changes together with the code.
   */
  describe.each([MovementType.INBOUND, MovementType.RETURN])(
    'current behaviour, waits for a decision: %s of goods that are already in stock',
    (type) => {
      const facts = async (w: World) => {
        const [row] = await ds.query(
          `SELECT (SELECT SUM(quantity)::int FROM inventory_items WHERE tenant_id = $1) AS stock,
                  (SELECT SUM(quantity)::int FROM inventory_movements
                   WHERE tenant_id = $1 AND type IN ('INBOUND', 'RETURN')) AS received`,
          [w.tenantId],
        );
        return row as { stock: number; received: number };
      };

      it('moves the goods between cells, while the journal says that new ones came', async () => {
        const w = await world();
        const item = await receive(w, w.a, 10, 'L1');
        await move(w, item, w.b, 4, { type });
        expect(await facts(w)).toEqual({ stock: 10, received: 14 });
        // By cells the journal still agrees: the source cell is written in the movement.
        await expectStock(w, { 'a/L1': 6, 'b/L1': 4 });
      });

      it('into the same cell changes no stock and still writes a receipt', async () => {
        const w = await world();
        const item = await receive(w, w.a, 10, 'L1');
        await move(w, item, w.a, 4, { type });
        expect(await facts(w)).toEqual({ stock: 10, received: 14 });
        await expectStock(w, { 'a/L1': 10 });
      });
    },
  );

  it('a repeated product import changes nothing and says so, also when two come at once', async () => {
    const w = await world();
    const first = await inventory.createProduct(w.tenantId, {
      sku: 'Milk-1',
      name: 'Milk',
      barcode: '111',
      minStockLevel: 5,
    });
    const taken = { response: { code: 'ALREADY_EXISTS' }, status: 409 };
    for (const sku of ['Milk-1', 'MILK-1', ' milk-1 '])
      await expect(
        inventory.createProduct(
          w.tenantId,
          plainToInstance(CreateProductDto, { sku, name: 'Other', barcode: '222' }),
        ),
      ).rejects.toMatchObject(taken);
    expect(await inventory.getProduct(w.tenantId, first.id)).toMatchObject({
      name: 'Milk',
      barcode: '111',
      minStockLevel: 5,
    });

    const both = await Promise.allSettled(
      ['A', 'B'].map((name) => inventory.createProduct(w.tenantId, { sku: 'NEW-1', name })),
    );
    const refused = both.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
    expect(refused).toHaveLength(1);
    expect(refused[0].reason).toMatchObject(taken);
  });
});
