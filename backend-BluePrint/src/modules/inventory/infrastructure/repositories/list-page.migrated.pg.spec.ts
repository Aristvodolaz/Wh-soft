import { randomUUID } from 'crypto';
import { join } from 'path';
import { DataSource } from 'typeorm';
import { Order } from '../../../orders/domain/entities/order.entity';
import { OrderRepository } from '../../../orders/infrastructure/repositories/order.repository';
import { Task, TaskPriority, TaskStatus } from '../../../tasks/domain/entities/task.entity';
import { TaskRepository } from '../../../tasks/infrastructure/repositories/task.repository';
import { Cell } from '../../../warehouse/domain/entities/cell.entity';
import { CellRepository } from '../../../warehouse/infrastructure/repositories/cell.repository';
import { InventoryService } from '../../application/services/inventory.service';
import { ListQuery, sliceList } from '../../application/services/movement-page';
import { InventoryItem } from '../../domain/entities/inventory-item.entity';
import { InventoryMovement, MovementType } from '../../domain/entities/inventory-movement.entity';
import { Product } from '../../domain/entities/product.entity';
import { InventoryItemRepository } from './inventory-item.repository';
import { InventoryMovementRepository } from './inventory-movement.repository';
import { ProductRepository } from './product.repository';

/** List pages on the MIGRATED schema. Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings, a *_test database. */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('list pages (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  const [tenantId, warehouseId, otherWarehouseId] = [randomUUID(), randomUUID(), randomUUID()];

  /** Follows the cursor to the end, as the web does, and returns every id it was given. */
  const walk = async (
    load: (query: ListQuery) => Promise<Array<{ id: string; createdAt: Date }>>,
    search?: string,
  ) => {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const query = { limit: 3, cursor, search };
      const page = sliceList(await load(query), query);
      ids.push(...page.items.map((row) => row.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor && ids.length < 50);
    return ids;
  };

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
      entities: [join(__dirname, '../../../**/*.entity.ts')],
    });
    await ds.initialize();
    await ds.query(`INSERT INTO tenants (id, name, slug) VALUES ($1::uuid,'L',$2)`, [
      tenantId,
      `list-${tenantId}`,
    ]);
    await ds.query(
      `INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$3,'W','W'), ($2,$3,'V','V')`,
      [warehouseId, otherWarehouseId, tenantId],
    );
    // One statement per table: rows of one transaction differ by microseconds only, or not at all.
    const at = `'2026-03-10T09:00:00.000100Z'::timestamptz + (n % 4) * interval '200 microseconds'`;
    await ds.query(
      `INSERT INTO products (tenant_id, sku, name, created_at) SELECT $1, 'S-' || n, 'Кофе ' || n, ${at} FROM generate_series(1,8) n`,
      [tenantId],
    );
    await ds.query(
      `INSERT INTO inventory_items (tenant_id, warehouse_id, product_id, quantity, created_at)
       SELECT p.tenant_id, $2, p.id, 5, ${at} FROM (SELECT *, row_number() OVER () n FROM products WHERE tenant_id = $1) p`,
      [tenantId, warehouseId],
    );
    await ds.query(
      `INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, completed_at, created_at)
       SELECT i.tenant_id, i.warehouse_id, i.product_id, i.id, 'INBOUND', 'COMPLETED', 1, now(), i.created_at FROM inventory_items i WHERE i.tenant_id = $1`,
      [tenantId],
    );
    await ds.query(
      `INSERT INTO orders (tenant_id, warehouse_id, order_number, type, status, customer_name, created_at)
       SELECT $1, $2, 'N-' || n, 'OUTBOUND', 'DRAFT', 'ООО Ромашка ' || n, ${at} FROM generate_series(1,8) n`,
      [tenantId, warehouseId],
    );
    await ds.query(
      `INSERT INTO tasks (tenant_id, warehouse_id, type, status, title, created_at)
       SELECT $1, CASE WHEN n <= 8 THEN $2::uuid ELSE $3::uuid END, 'PICK', 'PENDING', 'Сборка ' || n, ${at} FROM generate_series(1,12) n`,
      [tenantId, warehouseId, otherWarehouseId],
    );
  }, 30000);

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    for (const table of [
      'tasks',
      'orders',
      'inventory_movements',
      'inventory_items',
      'products',
      'warehouses',
    ])
      await ds.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
    await ds.query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    await ds.destroy();
  });

  it('gives every row exactly once when rows share a millisecond, and finds Cyrillic text in any case', async () => {
    const products = new ProductRepository(ds.getRepository(Product));
    const items = new InventoryItemRepository(ds.getRepository(InventoryItem), ds);
    const orders = new OrderRepository(ds.getRepository(Order));
    const tasks = new TaskRepository(ds.getRepository(Task));
    const lists = {
      products: [(q: ListQuery) => products.findActivePage(tenantId, q), 'кОФЕ 7'],
      items: [(q: ListQuery) => items.findPage(warehouseId, tenantId, q), 'кОФЕ 7'],
      orders: [(q: ListQuery) => orders.findAllByTenant(tenantId, q), 'рОМАШКА 7'],
      tasks: [(q: ListQuery) => tasks.findAllByTenant(tenantId, { ...q, warehouseId }), 'сБОРКА 7'],
    } as const;
    for (const [name, [load, term]] of Object.entries(lists)) {
      const ids = await walk(load);
      expect([name, ids.length, new Set(ids).size]).toEqual([name, 8, 8]);
      expect([name, (await walk(load, term)).length]).toEqual([name, 1]);
      expect([name, (await walk(load, '%')).length]).toEqual([name, 0]);
    }
  });

  it('opens the search with the exact SKU or barcode, however old, and gives it once', async () => {
    const repository = new ProductRepository(ds.getRepository(Product));
    const service = new InventoryService(
      ...([repository] as unknown as ConstructorParameters<typeof InventoryService>),
    );
    await ds.query(
      `INSERT INTO products (tenant_id, sku, name, barcode, is_active, created_at)
       VALUES ($1, 'S-', 'Старый', '4600000000017', true, '2020-01-01'), ($1, 'S-1X', 'Снят', NULL, false, now())`,
      [tenantId],
    );
    try {
      const skus: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await service.listProducts(tenantId, { search: ' s- ', limit: 3, cursor });
        skus.push(...page.items.map((product) => product.sku));
        cursor = page.nextCursor ?? undefined;
      } while (cursor && skus.length < 50);
      expect(skus[0]).toBe('S-');
      expect([skus.length, new Set(skus).size]).toEqual([9, 9]);
      // A box code holds the same number with a leading zero.
      const byBox = await service.listProducts(tenantId, { search: '04600000000017' });
      expect(byBox.items.map((product) => product.sku)).toEqual(['S-']);
      expect((await service.listProducts(tenantId, { search: 'S-1X' })).items).toEqual([]);
    } finally {
      await ds.query(`DELETE FROM products WHERE tenant_id = $1 AND sku IN ('S-', 'S-1X')`, [
        tenantId,
      ]);
    }
  });

  it('gives every movement exactly once', async () => {
    const movements = new InventoryMovementRepository(ds.getRepository(InventoryMovement));
    const ids = await walk((query) => {
      const [createdAt, id] = query.cursor?.split('|') ?? [];
      return movements.findPage({
        tenantId,
        warehouseId,
        limit: 4,
        cursor: id ? { createdAt, id } : undefined,
      });
    });
    expect([ids.length, new Set(ids).size]).toEqual([8, 8]);
  });

  it('limits tasks to the allowed warehouses before it cuts the page', async () => {
    const tasks = new TaskRepository(ds.getRepository(Task));
    const allowed = (allowedWarehouseIds: string[] | null) =>
      walk((q) => tasks.findAllByTenant(tenantId, { ...q, allowedWarehouseIds }));
    expect((await allowed([otherWarehouseId])).length).toBe(4);
    expect((await allowed([])).length).toBe(0);
    expect((await allowed(null)).length).toBe(12);
  });

  it('finds tasks by several statuses, priority and employee', async () => {
    const tasks = new TaskRepository(ds.getRepository(Task));
    const pick = (statuses: TaskStatus[], priority?: TaskPriority, assignedTo?: string) =>
      tasks.findAllByTenant(tenantId, { warehouseId, statuses, priority, assignedTo });
    const [task] = await tasks.findAllByTenant(tenantId, { warehouseId });
    const { PENDING, ASSIGNED, IN_PROGRESS } = TaskStatus;
    const others = Object.values(TaskStatus).filter((status) => status !== task.status);
    expect(await pick([task.status, ...others])).toHaveLength(8);
    expect(await pick(others)).toHaveLength(0);
    expect(await pick([])).toHaveLength(8);
    expect(await pick([PENDING, ASSIGNED, IN_PROGRESS], TaskPriority.URGENT)).toHaveLength(0);
    expect(await pick([], undefined, randomUUID())).toHaveLength(0);
  });

  it('finds an article saved with spaces as taken, but not for the product itself', async () => {
    const products = new ProductRepository(ds.getRepository(Product));
    const [{ id }] = await ds.query(
      `INSERT INTO products (tenant_id, sku, name) VALUES ($1, '  OLD 1 ', 'Старый') RETURNING id`,
      [tenantId],
    );
    try {
      expect(await products.existsBySku('old 1', tenantId)).toBe(true);
      expect(await products.existsBySku('old 1', tenantId, id)).toBe(false);
      expect(await products.existsBySku('OLD1', tenantId)).toBe(false);
      expect(await products.existsBySku('old 1', randomUUID())).toBe(false);
    } finally {
      await ds.query(`DELETE FROM products WHERE id = $1`, [id]);
    }
  });

  it('looks inside the indexes under row-level security, without reading every row', async () => {
    const role = `plan_${randomUUID().slice(0, 8)}`;
    const runner = ds.createQueryRunner();
    await runner.startTransaction(); // rolled back together with the role
    try {
      const [{ id: zoneId }] = await runner.query(
        `INSERT INTO zones (tenant_id, warehouse_id, name, code, type) VALUES ($1, $2, 'P', 'P', 'STORAGE') RETURNING id`,
        [tenantId, warehouseId],
      );
      await runner.query(
        `INSERT INTO cells (tenant_id, warehouse_id, zone_id, code) SELECT $1, $2, $3, 'P-' || n FROM generate_series(1, 2000) n`,
        [tenantId, warehouseId, zoneId],
      );
      // Enough rows for the choice of an index not to be a matter of chance.
      await runner.query(
        `INSERT INTO products (tenant_id, sku, name) SELECT $1, 'P-' || n, 'P' FROM generate_series(1, 2000) n`,
        [tenantId],
      );
      await runner.query(
        `INSERT INTO inventory_movements (tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, created_at)
         SELECT tenant_id, $2, product_id, id, 'INBOUND', 'COMPLETED', 1, now() - n * interval '1 hour'
         FROM inventory_items, generate_series(1, 300) n WHERE tenant_id = $1`,
        [tenantId, warehouseId],
      );
      await runner.query(`ANALYZE cells, products, inventory_movements`);
      await runner.query(`CREATE ROLE ${role}`);
      await runner.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${role}`);
      await runner.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
      await runner.query(`SET LOCAL enable_seqscan = off`);
      await runner.query(`SET LOCAL enable_bitmapscan = off`);
      await runner.query(`SET LOCAL enable_sort = off`);
      await runner.query(`SET LOCAL ROLE ${role}`);
      /** The plan of the first statement that `run` sends. */
      const planOf = async (run: () => Promise<unknown>) => {
        const query = jest.spyOn(runner, 'query');
        await run();
        const [sql, params] = query.mock.calls[0];
        query.mockRestore();
        const rows: Array<Record<string, string>> = await runner.query(`EXPLAIN ${sql}`, params);
        return rows.map((row) => row['QUERY PLAN']).join('\n');
      };
      const { manager } = runner;
      const products = new ProductRepository(manager.getRepository(Product));
      const movements = new InventoryMovementRepository(manager.getRepository(InventoryMovement));
      const page = { tenantId, warehouseId, limit: 4 };
      const at = '2026-03-10T09:00:00.000Z';
      expect(await planOf(() => products.existsBySku('S-1', tenantId))).toMatch(
        /Index Cond: .*sku_trimmed = /,
      );
      for (const old of [{ endUtc: at }, { cursor: { createdAt: at, id: randomUUID() } }])
        expect(await planOf(() => movements.findPage({ ...page, ...old }))).toMatch(
          /idx_movements_list_page[^\n]*\n\s*Index Cond: .*created_at < /,
        );
      // A rare type has its own small index; otherwise the whole journal is read to find a few rows.
      for (const type of [MovementType.ADJUSTMENT, MovementType.RETURN, MovementType.DAMAGED])
        expect(await planOf(() => movements.findPage({ ...page, type }))).toContain(
          'idx_movements_rare_page',
        );
      // One read of the stock for the whole zone, not one per cell.
      const cells = new CellRepository(manager.getRepository(Cell), ds);
      await runner.query(`SET LOCAL enable_seqscan = on`);
      expect(await planOf(() => cells.findAllByZone(zoneId, tenantId))).not.toMatch(
        /Index Cond: \(cell_id = /,
      );
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it('leaves a malformed cursor to sliceList', async () => {
    const orders = new OrderRepository(ds.getRepository(Order));
    const query = { cursor: 'broken' };
    const rows = await orders.findAllByTenant(tenantId, query);
    expect(() => sliceList(rows, query)).toThrow();
  });
});
