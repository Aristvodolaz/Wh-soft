import { randomUUID } from 'crypto';
import { resolve } from 'path';
import { DataSource, EntityManager } from 'typeorm';
import { JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import { rowsOf } from '../../../../shared/database/rows-of';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import { CELL_USE } from '../../../analytics/application/services/kpi-sql';
import { applyStockAdjustment } from '../../../inventory/application/services/stock-adjust';
import { InventoryItem } from '../../../inventory/domain/entities/inventory-item.entity';
import {
  InventoryMovement,
  MovementType,
} from '../../../inventory/domain/entities/inventory-movement.entity';
import { Product } from '../../../inventory/domain/entities/product.entity';
import { InventoryItemRepository } from '../../../inventory/infrastructure/repositories/inventory-item.repository';
import { InventoryMovementRepository } from '../../../inventory/infrastructure/repositories/inventory-movement.repository';
import { ProductRepository } from '../../../inventory/infrastructure/repositories/product.repository';
import { InventoryService } from '../../../inventory/application/services/inventory.service';
import { cellSize, productSize, sizeRefusal } from '../../../inventory/domain/cell-fit';
import { StockCountService } from '../../../inventory/application/services/stock-count.service';
import { SyncOperationType } from '../../../sync/application/dto/sync.dto';
import { SyncService } from '../../../sync/application/services/sync.service';
import { TaskData } from '../../../sync/application/services/task-data';
import { createOrderTasks } from '../../../tasks/application/services/order-tasks';
import { TasksService } from '../../../tasks/application/services/tasks.service';
import { Task, TaskType } from '../../../tasks/domain/entities/task.entity';
import { TaskRepository } from '../../../tasks/infrastructure/repositories/task.repository';
import { CellMapService } from '../../../warehouse/application/services/cell-map.service';
import { WarehouseService } from '../../../warehouse/application/services/warehouse.service';
import { Cell } from '../../../warehouse/domain/entities/cell.entity';
import { Warehouse } from '../../../warehouse/domain/entities/warehouse.entity';
import { Zone, ZoneType } from '../../../warehouse/domain/entities/zone.entity';
import { CellRepository } from '../../../warehouse/infrastructure/repositories/cell.repository';
import { WarehouseRepository } from '../../../warehouse/infrastructure/repositories/warehouse.repository';
import { ZoneRepository } from '../../../warehouse/infrastructure/repositories/zone.repository';
import { Order, OrderStatus, OrderType } from '../../domain/entities/order.entity';
import { OrderItem } from '../../domain/entities/order-item.entity';
import { OrderItemRepository } from '../../infrastructure/repositories/order-item.repository';
import { OrderRepository } from '../../infrastructure/repositories/order.repository';
import { CompleteReceivedSupplies1710000000210 } from '../../../../infrastructure/database/migrations/1710000000210-CompleteReceivedSupplies';
import { applyConfirm } from './order-commands';
import { OrdersService } from './orders.service';

/**
 * The whole warehouse path on the MIGRATED schema, through the services behind the web routes and the
 * terminal's /sync/push: receipt → put-away → reserve → pick → ship → count. Only tenants and users are
 * inserted directly. Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings, database name ending in _test.
 */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('warehouse flow (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  let api: ReturnType<typeof services>;
  const tenants: string[] = [];

  function services(source: DataSource) {
    const events = { publish: jest.fn() } as never;
    const scope = new CommandScopeService(source);
    const tasks = new TasksService(
      new TaskRepository(source.getRepository(Task)),
      { findById: async (id: string) => ({ id, isActive: true }) } as never,
      events,
      scope,
      source,
    );
    const inventory = new InventoryService(
      new ProductRepository(source.getRepository(Product)),
      new InventoryItemRepository(source.getRepository(InventoryItem), source),
      new InventoryMovementRepository(source.getRepository(InventoryMovement)),
      source,
      events,
      scope,
    );
    return {
      tasks,
      inventory,
      counts: new StockCountService(source, scope),
      sync: new SyncService(source, inventory, tasks),
      map: new CellMapService(source),
      warehouses: new WarehouseService(
        new WarehouseRepository(source.getRepository(Warehouse)),
        new ZoneRepository(source.getRepository(Zone)),
        new CellRepository(source.getRepository(Cell), source),
      ),
      orders: new OrdersService(
        new OrderRepository(source.getRepository(Order)),
        new OrderItemRepository(source.getRepository(OrderItem)),
        events,
        scope,
        source,
      ),
    };
  }

  /** The same database, but the chosen statement fails, as when the connection drops half way. */
  function failingAt(pattern: RegExp) {
    const broken = new Proxy(ds, {
      get(target, key) {
        if (key === 'transaction') {
          return (work: (manager: EntityManager) => Promise<unknown>) =>
            target.transaction((manager) =>
              work(
                new Proxy(manager, {
                  get(inner, name) {
                    if (name === 'query') {
                      return (text: string, params?: unknown[]) =>
                        pattern.test(text)
                          ? Promise.reject(new Error('connection lost'))
                          : inner.query(text, params);
                    }
                    const value = Reflect.get(inner, name, inner);
                    return typeof value === 'function' ? value.bind(inner) : value;
                  },
                }),
              ),
            );
        }
        const value = Reflect.get(target, key, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    return services(broken as DataSource);
  }

  beforeAll(async () => {
    if (!process.env.ORDERS_PG_DATABASE?.endsWith('_test'))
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
    api = services(ds);
  }, 30000);

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    for (const id of tenants) {
      for (const table of [
        'stock_counts',
        'task_effects',
        'task_events',
        'order_shipments',
        'order_picks',
        'order_reservations',
        'inbound_receipts',
        'inventory_movements',
        'tasks',
        'order_items',
        'orders',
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
    const tenantId = randomUUID();
    tenants.push(tenantId);
    await ds.query(`INSERT INTO tenants (id, name, slug) VALUES ($1,'Flow',$2)`, [
      tenantId,
      `wf-${tenantId}`,
    ]);
    const [manager, worker] = [randomUUID(), randomUUID()];
    for (const [id, role] of [
      [manager, 'MANAGER'],
      [worker, 'WORKER'],
    ]) {
      await ds.query(
        `INSERT INTO users (id, tenant_id, first_name, last_name, email, role) VALUES ($1,$2,$3,'Test',$4,$5)`,
        [id, tenantId, role, `wf-${id}@example.invalid`, role],
      );
    }
    const warehouse = await api.warehouses.createWarehouse(tenantId, { name: 'Main', code: 'WH' });
    const cells: Record<string, string> = {};
    const zones: Record<string, string> = {};
    for (const [code, type, names] of [
      ['RCV', ZoneType.RECEIVING, ['DOCK']],
      ['STO', ZoneType.STORAGE, ['A-1', 'A-2', 'A-3']],
    ] as const) {
      const zone = await api.warehouses.createZone(tenantId, warehouse.id, {
        name: code,
        code,
        type,
      });
      zones[code] = zone.id;
      await api.warehouses.bulkCreateCells(tenantId, warehouse.id, {
        zoneId: zone.id,
        cells: names.map((name) => ({ code: name, barcode: `${tenantId.slice(0, 8)}-${name}` })),
      });
    }
    for (const cell of await ds.query(`SELECT id, code FROM cells WHERE tenant_id = $1`, [
      tenantId,
    ])) {
      cells[cell.code] = cell.id;
    }
    const product = await api.inventory.createProduct(tenantId, {
      sku: 'MILK',
      name: 'Milk',
      barcode: '4601234567893',
    });
    const jwt = (sub: string, role: string) => ({ sub, tenantId, role }) as unknown as JwtPayload;
    return {
      tenantId,
      warehouseId: warehouse.id,
      cells,
      zones,
      productId: product.id,
      manager: jwt(manager, 'MANAGER'),
      worker: jwt(worker, 'WORKER'),
    };
  }
  type World = Awaited<ReturnType<typeof world>>;

  async function order(w: World, type: OrderType, quantities: number[], productId = w.productId) {
    const created = await api.orders.createOrder(w.tenantId, w.manager.sub, {
      warehouseId: w.warehouseId,
      type,
      priority: 3,
      customerName: 'Client',
      items: quantities.map((requestedQuantity) => ({ productId, requestedQuantity })),
    });
    return created.id;
  }
  const confirm = (w: World, id: string) =>
    api.orders.transitionStatus(w.tenantId, id, OrderStatus.CONFIRMED, w.manager.sub);
  const orderStatus = async (id: string): Promise<string> =>
    (await ds.query(`SELECT status FROM orders WHERE id = $1`, [id]))[0].status;

  const openTasks = (
    w: World,
    type: string,
  ): Promise<
    Array<{
      id: string;
      quantity: number;
      from_cell_id: string | null;
      metadata: Record<string, string>;
    }>
  > =>
    ds.query(
      `SELECT id, quantity, from_cell_id, metadata FROM tasks
       WHERE tenant_id = $1 AND type::text = $2 AND status IN ('PENDING','ASSIGNED','IN_PROGRESS')
       ORDER BY created_at, metadata->>'lotNumber'`,
      [w.tenantId, type],
    );

  async function push(
    user: JwtPayload,
    type: SyncOperationType,
    payload: Record<string, unknown>,
    opId: string = randomUUID(),
    on = api,
  ) {
    const res = await on.sync.push(user, {
      deviceId: 'tsd-1',
      operations: [{ opId, type, occurredAt: '2026-01-01T00:00:00.000Z', payload }],
    });
    return res.results[0];
  }
  /** What the terminal does with a free task: claim, start, complete with the scan. */
  async function scanTask(
    user: JwtPayload,
    taskId: string,
    scan: Record<string, unknown>,
    opId?: string,
  ) {
    await take(user, taskId);
    return push(user, SyncOperationType.TASK_COMPLETE, { taskId, ...scan }, opId);
  }
  async function take(user: JwtPayload, taskId: string) {
    await api.tasks.claimTask({ id: user.sub, tenantId: user.tenantId, role: user.role }, taskId);
    expect(await push(user, SyncOperationType.TASK_START, { taskId })).toMatchObject({
      outcome: 'APPLIED',
    });
  }

  /** Receives a one-line supply straight into a storage cell from the web. */
  async function receive(
    w: World,
    quantity: number,
    lot: Record<string, unknown>,
    cellId = w.cells['A-1'],
  ) {
    const id = await order(w, OrderType.INBOUND, [quantity]);
    await confirm(w, id);
    const [line] = await ds.query(`SELECT id FROM order_items WHERE order_id = $1`, [id]);
    const receipt = await api.orders.receiveLine(w.tenantId, id, line.id, {
      commandId: randomUUID(),
      warehouseId: w.warehouseId,
      actualQuantity: quantity,
      performedBy: w.manager.sub,
      cellId,
      ...lot,
    } as never);
    return receipt.inventoryItemId as string;
  }

  /** Books balance: every row equals the sum of its movements, and holds exactly the live reservations. */
  async function assertLedger(w: World) {
    const [{ total, reserved, negative }] = await ds.query(
      `SELECT COALESCE(SUM(quantity),0)::int AS total, COALESCE(SUM(reserved_quantity),0)::int AS reserved,
              (count(*) FILTER (WHERE quantity < reserved_quantity OR reserved_quantity < 0))::int AS negative
       FROM inventory_items WHERE tenant_id = $1`,
      [w.tenantId],
    );
    const [{ moved }] = await ds.query(
      `SELECT COALESCE(SUM(CASE type WHEN 'INBOUND' THEN quantity WHEN 'OUTBOUND' THEN -quantity
         WHEN 'ADJUSTMENT' THEN (substring(notes from 'after=(\\d+)'))::int - (substring(notes from 'before=(\\d+)'))::int
         ELSE 0 END),0)::int AS moved
       FROM inventory_movements WHERE tenant_id = $1`,
      [w.tenantId],
    );
    const [{ held }] = await ds.query(
      `SELECT COALESCE(SUM(quantity),0)::int AS held FROM order_reservations WHERE tenant_id = $1 AND released = false`,
      [w.tenantId],
    );
    expect({ total, negative }).toEqual({ total: moved, negative: 0 });
    expect(reserved).toBe(held);
    await occupiedCells(w);
    return total as number;
  }

  /** Codes of the occupied cells. The cell list, the map and the KPI must agree with the stock and each other. */
  async function occupiedCells(w: World): Promise<string[]> {
    const stock: Array<{ code: string }> = await ds.query(
      `SELECT DISTINCT c.code FROM inventory_items i JOIN cells c ON c.id = i.cell_id
       WHERE i.tenant_id = $1 AND i.quantity > 0 ORDER BY c.code`,
      [w.tenantId],
    );
    const codes = stock.map((row) => row.code);
    const listed = await Promise.all(
      Object.values(w.zones).map((id) =>
        api.warehouses.listCellsByZone(w.tenantId, w.warehouseId, id),
      ),
    );
    const flagged = listed.flat().filter((cell) => cell.isOccupied);
    expect(flagged.map((cell) => cell.code).sort()).toEqual(codes);
    const map = await api.map.cellMap(w.tenantId, w.warehouseId);
    const onMap = map.filter((cell) => cell.status === 'OCCUPIED');
    expect(onMap.map((cell) => cell.cellCode).sort()).toEqual(codes);
    const [kpi] = await ds.query(CELL_USE, [w.tenantId, w.warehouseId]);
    expect(Number(kpi.occupied_cells)).toBe(codes.length);
    return codes;
  }

  it('runs receipt, put-away, FEFO pick, partial and full shipment, and a count; tasks appear and close by themselves', async () => {
    const w = await world();

    // Supply of two lots: the later expiry arrives first, so FIFO and FEFO differ.
    const supply = await order(w, OrderType.INBOUND, [6, 4]);
    expect(
      (await ds.query(`SELECT customer_name, priority FROM orders WHERE id = $1`, [supply]))[0],
    ).toEqual({
      customer_name: 'Client',
      priority: 3,
    });
    expect(await openTasks(w, 'RECEIVE')).toHaveLength(0);
    await confirm(w, supply);
    const receives = await openTasks(w, 'RECEIVE');
    expect(receives.map((t) => t.quantity).sort()).toEqual([4, 6]);

    const scans: Record<number, Record<string, string>> = {
      6: { lotNumber: 'LATE', expiryDate: '2099-12-31' },
      4: { lotNumber: 'SOON', expiryDate: '2099-01-31' },
    };
    for (const task of receives.sort((a, b) => b.quantity - a.quantity)) {
      const op = randomUUID();
      const scan = {
        productId: w.productId,
        cellId: w.cells.DOCK,
        quantity: task.quantity,
        ...scans[task.quantity],
      };
      expect(await scanTask(w.worker, task.id, scan, op)).toMatchObject({ outcome: 'APPLIED' });
      // The answer was lost: the terminal sends the same operation again.
      expect(
        await push(w.worker, SyncOperationType.TASK_COMPLETE, { taskId: task.id, ...scan }, op),
      ).toMatchObject({
        outcome: 'DUPLICATE',
      });
    }
    const dock = await ds.query(
      `SELECT lot_number, expiry_date::text AS expiry, quantity FROM inventory_items WHERE tenant_id = $1 ORDER BY lot_number`,
      [w.tenantId],
    );
    expect(dock).toEqual([
      { lot_number: 'LATE', expiry: '2099-12-31', quantity: 6 },
      { lot_number: 'SOON', expiry: '2099-01-31', quantity: 4 },
    ]);
    expect(await openTasks(w, 'RECEIVE')).toHaveLength(0);

    // The put-away names the row, so the terminal scans only the cell. A part leaves a task for the rest.
    const putAways = await openTasks(w, 'PUT_AWAY');
    expect(putAways.map((t) => [t.metadata.lotNumber, t.quantity]).sort()).toEqual([
      ['LATE', 6],
      ['SOON', 4],
    ]);
    const late = putAways.find((t) => t.metadata.lotNumber === 'LATE')!;
    const soon = putAways.find((t) => t.metadata.lotNumber === 'SOON')!;
    expect(
      await scanTask(w.worker, late.id, { cellId: w.cells['A-1'], quantity: 2 }),
    ).toMatchObject({ outcome: 'APPLIED' });
    const [rest] = (await openTasks(w, 'PUT_AWAY')).filter((t) => t.metadata.lotNumber === 'LATE');
    expect(rest.quantity).toBe(4);
    expect(
      await scanTask(w.worker, rest.id, { cellId: w.cells['A-1'], quantity: 4 }),
    ).toMatchObject({ outcome: 'APPLIED' });
    // The other one is placed from the web: its task closes and nobody carries the goods twice.
    await api.orders.placeReceipt(
      w.tenantId,
      w.warehouseId,
      soon.metadata.inventoryItemId,
      w.cells['A-2'],
      w.manager.sub,
    );
    expect(await openTasks(w, 'PUT_AWAY')).toHaveLength(0);
    const map = await api.map.cellMap(w.tenantId, w.warehouseId);
    expect(Object.fromEntries(map.map((c) => [c.cellCode, c.totalQuantity]))).toEqual({
      DOCK: 0,
      'A-1': 6,
      'A-2': 4,
      'A-3': 0,
    });
    expect(await assertLedger(w)).toBe(10);

    // FEFO takes the lot that expires first, then the other one.
    const sale = await order(w, OrderType.OUTBOUND, [7]);
    await confirm(w, sale);
    const picks = await openTasks(w, 'PICK');
    expect(picks.map((t) => [t.metadata.lotNumber, t.quantity]).sort()).toEqual([
      ['LATE', 3],
      ['SOON', 4],
    ]);
    const pickSoon = picks.find((t) => t.metadata.lotNumber === 'SOON')!;
    const pickLate = picks.find((t) => t.metadata.lotNumber === 'LATE')!;

    // A wrong cell is refused and changes nothing; then a part of the pick.
    await take(w.worker, pickSoon.id);
    expect(
      await push(w.worker, SyncOperationType.TASK_COMPLETE, {
        taskId: pickSoon.id,
        cellId: w.cells['A-1'],
        quantity: 4,
      }),
    ).toMatchObject({ outcome: 'REJECTED' });
    expect(await orderStatus(sale)).toBe('CONFIRMED');
    expect(
      await push(w.worker, SyncOperationType.TASK_COMPLETE, {
        taskId: pickSoon.id,
        cellId: w.cells['A-2'],
        quantity: 3,
      }),
    ).toMatchObject({ outcome: 'APPLIED' });
    expect(await orderStatus(sale)).toBe('IN_PICKING');

    // Partial shipment of what is picked, from the web.
    const partial = { commandId: randomUUID(), allowPartial: true, performedBy: w.manager.sub };
    expect(await api.orders.shipOrder(w.tenantId, sale, partial)).toMatchObject({ deducted: 3 });
    expect(await api.orders.shipOrder(w.tenantId, sale, partial)).toMatchObject({ deducted: 0 });
    expect(await assertLedger(w)).toBe(7);

    // The rest: one unit from the web by EAN written as GTIN-14, three by the second task.
    const [last] = (await openTasks(w, 'PICK')).filter((t) => t.metadata.lotNumber === 'SOON');
    expect(last.quantity).toBe(1);
    const webPick = await api.orders.pickLine(w.tenantId, sale, {
      commandId: randomUUID(),
      barcode: '04601234567893',
      quantity: 1,
      performedBy: w.manager.sub,
    });
    expect(webPick.quantity).toBe(1);
    expect((await openTasks(w, 'PICK')).reduce((sum, t) => sum + t.quantity, 0)).toBe(3);
    for (const task of await openTasks(w, 'PICK')) {
      expect(await scanTask(w.worker, task.id, {})).toMatchObject({ outcome: 'APPLIED' });
    }
    expect(pickLate).toBeDefined();
    expect(await orderStatus(sale)).toBe('PICKED');

    // Shipping is a task too, but only for those who may write stock off.
    const [ship] = await openTasks(w, 'SHIP');
    expect(ship.quantity).toBe(4);
    await expect(take(w.worker, ship.id)).rejects.toThrow(/Отгрузку/);
    await expect(
      api.tasks.autoAssign(
        { id: w.worker.sub, tenantId: w.tenantId, role: w.worker.role },
        w.warehouseId,
      ),
    ).rejects.toThrow();
    expect(await scanTask(w.manager, ship.id, {})).toMatchObject({ outcome: 'APPLIED' });
    expect(await orderStatus(sale)).toBe('SHIPPED');
    expect(await openTasks(w, 'SHIP')).toHaveLength(0);
    expect(await assertLedger(w)).toBe(3);

    // Count: one unit is missing.
    const commandId = randomUUID();
    const dto = { commandId, warehouseId: w.warehouseId };
    const sheet = await api.counts.create(w.tenantId, w.manager.sub, dto);
    expect((await api.counts.create(w.tenantId, w.manager.sub, dto)).items).toHaveLength(
      sheet.items.length,
    );
    const ref = { tenantId: w.tenantId, warehouseId: w.warehouseId, countId: commandId };
    await expect(api.counts.close(ref, w.manager.sub)).rejects.toThrow(/Не пересчитано/);
    const [line] = sheet.items;
    expect(line).toMatchObject({ expectedQuantity: 3, lotNumber: 'LATE', cellCode: 'A-1' });
    await api.counts.record(ref, w.manager.sub, [
      { lineId: line.id, countedQuantity: 2, expectedQuantity: 3 },
    ]);
    expect(await assertLedger(w)).toBe(3); // counting alone changes nothing
    const closed = await Promise.all([
      api.counts.close(ref, w.manager.sub),
      api.counts.close(ref, w.manager.sub),
    ]);
    expect(closed.map((c) => [c.status, c.discrepancies])).toEqual([
      ['CLOSED', 1],
      ['CLOSED', 1],
    ]);
    expect(await assertLedger(w)).toBe(2);

    const history = await api.inventory.listMovements(w.tenantId, { warehouseId: w.warehouseId });
    expect(history.items.map((m) => m.type).sort()).toEqual([
      'ADJUSTMENT',
      'INBOUND',
      'INBOUND',
      'OUTBOUND',
      'OUTBOUND',
      'OUTBOUND',
      'TRANSFER',
      'TRANSFER',
      'TRANSFER',
    ]);
  }, 60000);

  it('FIFO reserves the older receipt, FEFO the earlier expiry', async () => {
    for (const [policy, lot] of [
      ['FIFO', 'OLD'],
      ['FEFO', 'SOON'],
    ] as const) {
      const w = await world();
      await receive(w, 5, { lotNumber: 'OLD', expiryDate: '2099-12-31' });
      await receive(w, 5, { lotNumber: 'SOON', expiryDate: '2099-01-31' });
      const sale = await order(w, OrderType.OUTBOUND, [5]);
      await ds.transaction(async (m) => {
        const sql = {
          query: async (text: string, params?: unknown[]) => rowsOf(await m.query(text, params)),
        };
        await applyConfirm(sql, { tenantId: w.tenantId, orderId: sale, policy });
        await createOrderTasks(sql, { tenantId: w.tenantId, orderId: sale });
      });
      expect((await openTasks(w, 'PICK')).map((t) => t.metadata.lotNumber)).toEqual([lot]);
    }
  });

  it('a serial is received as one unit and never twice', async () => {
    const w = await world();
    await receive(w, 1, { serialNumber: 'SN-1' });
    await expect(receive(w, 1, { serialNumber: 'SN-1' })).rejects.toMatchObject({ status: 409 });
    const [task] = await openTasks(w, 'RECEIVE');
    expect(
      await scanTask(w.worker, task.id, {
        cellId: w.cells.DOCK,
        quantity: 1,
        serialNumber: 'SN-1',
      }),
    ).toMatchObject({ outcome: 'REJECTED' });
    expect(
      await push(w.worker, SyncOperationType.TASK_COMPLETE, {
        taskId: task.id,
        cellId: w.cells.DOCK,
        quantity: 1,
        serialNumber: 'SN-2',
      }),
    ).toMatchObject({ outcome: 'APPLIED' });
    expect(await assertLedger(w)).toBe(2);
  });

  it('another organisation neither sees nor changes anything by id', async () => {
    const [a, b] = [await world(), await world()];
    const item = await receive(a, 5, { lotNumber: 'L' });
    const sale = await order(a, OrderType.OUTBOUND, [2]);
    await confirm(a, sale);
    const [pick] = await openTasks(a, 'PICK');
    const count = randomUUID();
    await api.counts.create(a.tenantId, a.manager.sub, {
      commandId: count,
      warehouseId: a.warehouseId,
    });

    const by = b.manager.sub;
    const foreign: Array<Promise<unknown>> = [
      api.orders.getOrder(b.tenantId, sale),
      confirm(b, sale),
      api.orders.pickLine(b.tenantId, sale, {
        commandId: randomUUID(),
        barcode: 'MILK',
        quantity: 1,
        performedBy: by,
      }),
      api.orders.shipOrder(b.tenantId, sale, {
        commandId: randomUUID(),
        allowPartial: true,
        performedBy: by,
      }),
      api.orders.placeReceipt(b.tenantId, a.warehouseId, item, a.cells['A-2'], by),
      api.tasks.claimTask({ id: by, tenantId: b.tenantId, role: b.manager.role }, pick.id),
      api.inventory.scan(b.tenantId, `${a.tenantId.slice(0, 8)}-A-1`, a.warehouseId),
      api.counts.get({ tenantId: b.tenantId, warehouseId: a.warehouseId, countId: count }),
      api.counts.close({ tenantId: b.tenantId, warehouseId: a.warehouseId, countId: count }, by),
      api.counts.create(b.tenantId, by, { commandId: randomUUID(), warehouseId: a.warehouseId }),
      // A known sheet id of another organisation must not open that sheet.
      api.counts.create(b.tenantId, by, { commandId: count, warehouseId: b.warehouseId }),
    ];
    const results = await Promise.allSettled(foreign);
    expect(results.map((r) => r.status)).toEqual(foreign.map(() => 'rejected'));
    expect(await push(b.manager, SyncOperationType.TASK_START, { taskId: pick.id })).toMatchObject({
      outcome: 'REJECTED',
    });
    expect(
      (await api.inventory.listMovements(b.tenantId, { warehouseId: a.warehouseId })).items,
    ).toEqual([]);
    expect((await api.inventory.listInventory(b.tenantId, a.warehouseId)).items).toEqual([]);
    expect(await orderStatus(sale)).toBe('CONFIRMED');
    expect(await assertLedger(a)).toBe(5);
    expect(await openTasks(b, 'PICK')).toEqual([]);
  });

  it('concurrent receive, reserve, pick and ship post each effect once', async () => {
    const w = await world();
    const done = (results: PromiseSettledResult<unknown>[]) =>
      results.filter((r) => r.status === 'fulfilled').length;

    // Web and terminal receive the same line at the same time.
    const supply = await order(w, OrderType.INBOUND, [10]);
    await confirm(w, supply);
    const [task] = await openTasks(w, 'RECEIVE');
    await take(w.worker, task.id);
    const [line] = await ds.query(`SELECT id FROM order_items WHERE order_id = $1`, [supply]);
    const web = () =>
      api.orders.receiveLine(w.tenantId, supply, line.id, {
        commandId: randomUUID(),
        warehouseId: w.warehouseId,
        actualQuantity: 10,
        performedBy: w.manager.sub,
        cellId: w.cells['A-1'],
      } as never);
    await Promise.allSettled([
      web(),
      push(w.worker, SyncOperationType.TASK_COMPLETE, {
        taskId: task.id,
        cellId: w.cells['A-1'],
        quantity: 10,
      }),
      web(),
    ]);
    expect(await assertLedger(w)).toBe(10);
    expect(await openTasks(w, 'RECEIVE')).toHaveLength(0);

    // Three orders of 4 compete for 10 units.
    const sales = await Promise.all([4, 4, 4].map((n) => order(w, OrderType.OUTBOUND, [n])));
    expect(done(await Promise.allSettled(sales.map((id) => confirm(w, id))))).toBe(2);
    expect((await openTasks(w, 'PICK')).map((t) => t.quantity)).toEqual([4, 4]);

    // The task and the web pick the same units.
    const [pick] = await openTasks(w, 'PICK');
    const [{ order_id: sale }] = await ds.query(`SELECT order_id FROM tasks WHERE id = $1`, [
      pick.id,
    ]);
    await take(w.worker, pick.id);
    await api.orders.transitionStatus(w.tenantId, sale, OrderStatus.IN_PICKING, w.manager.sub);
    await Promise.allSettled([
      push(w.worker, SyncOperationType.TASK_COMPLETE, { taskId: pick.id, quantity: 4 }),
      ...[1, 2].map(() =>
        api.orders.pickLine(w.tenantId, sale, {
          commandId: randomUUID(),
          barcode: 'MILK',
          quantity: 4,
          performedBy: w.manager.sub,
        }),
      ),
    ]);
    const [{ picked }] = await ds.query(
      `SELECT SUM(quantity)::int AS picked FROM order_picks WHERE order_id = $1`,
      [sale],
    );
    expect(picked).toBe(4);
    expect(await openTasks(w, 'SHIP')).toHaveLength(1);

    const [ship] = await openTasks(w, 'SHIP');
    await take(w.manager, ship.id);
    await Promise.allSettled([
      push(w.manager, SyncOperationType.TASK_COMPLETE, { taskId: ship.id }),
      ...[1, 2].map(() =>
        api.orders.shipOrder(w.tenantId, sale, {
          commandId: randomUUID(),
          allowPartial: false,
          performedBy: w.manager.sub,
        }),
      ),
    ]);
    expect(await orderStatus(sale)).toBe('SHIPPED');
    expect(await assertLedger(w)).toBe(6);
    expect(await openTasks(w, 'SHIP')).toHaveLength(0);
  }, 60000);

  it('a failure half way leaves no trace, and the same command then succeeds', async () => {
    const w = await world();
    const trace = async () =>
      (
        await ds.query(
          `SELECT (SELECT count(*) FROM inventory_movements WHERE tenant_id = $1)::int AS movements,
                  (SELECT count(*) FROM tasks WHERE tenant_id = $1)::int AS tasks,
                  (SELECT count(*) FROM tasks WHERE tenant_id = $1 AND status = 'COMPLETED')::int AS closed,
                  (SELECT count(*) FROM order_picks WHERE tenant_id = $1)::int AS picks,
                  (SELECT count(*) FROM order_shipments WHERE tenant_id = $1)::int AS shipments,
                  (SELECT count(*) FROM order_reservations WHERE tenant_id = $1)::int AS reservations,
                  (SELECT count(*) FROM inbound_receipts WHERE tenant_id = $1)::int AS receipts,
                  (SELECT COALESCE(SUM(quantity),0) FROM inventory_items WHERE tenant_id = $1)::int AS stock,
                  (SELECT COALESCE(SUM(reserved_quantity),0) FROM inventory_items WHERE tenant_id = $1)::int AS reserved`,
          [w.tenantId],
        )
      )[0];
    /** Runs the command against a database that dies at `pattern`, then again against a healthy one. */
    const failThenRetry = async <T>(
      pattern: RegExp,
      command: (on: typeof api) => Promise<T>,
    ): Promise<T> => {
      const before = await trace();
      await expect(command(failingAt(pattern))).rejects.toThrow('connection lost');
      expect(await trace()).toEqual(before);
      return command(api);
    };
    const by = w.manager.sub;

    const supply = await order(w, OrderType.INBOUND, [5]);
    await confirm(w, supply);
    const [receiveTask] = await openTasks(w, 'RECEIVE');
    await take(w.worker, receiveTask.id);
    const before = await trace();
    const op = randomUUID();
    const payload = { taskId: receiveTask.id, cellId: w.cells.DOCK, quantity: 5, lotNumber: 'L' };
    // The put-away task is the last step of a receipt; the terminal is told to retry, and does.
    expect(
      await push(
        w.worker,
        SyncOperationType.TASK_COMPLETE,
        payload,
        op,
        failingAt(/'PUT_AWAY'::task_type_enum/),
      ),
    ).toMatchObject({ outcome: 'RETRY' });
    expect(await trace()).toEqual(before);
    expect(await push(w.worker, SyncOperationType.TASK_COMPLETE, payload, op)).toMatchObject({
      outcome: 'APPLIED',
    });

    const [put] = await openTasks(w, 'PUT_AWAY');
    await failThenRetry(/INSERT INTO inventory_movements/, (on) =>
      on.orders.placeReceipt(
        w.tenantId,
        w.warehouseId,
        put.metadata.inventoryItemId,
        w.cells['A-1'],
        by,
      ),
    );

    const sale = await order(w, OrderType.OUTBOUND, [3]);
    await failThenRetry(/'PICK'::task_type_enum/, (on) =>
      on.orders.transitionStatus(w.tenantId, sale, OrderStatus.CONFIRMED, by),
    );
    await api.orders.transitionStatus(w.tenantId, sale, OrderStatus.IN_PICKING, by);
    const pick = { commandId: randomUUID(), barcode: 'MILK', quantity: 3, performedBy: by };
    await failThenRetry(/'SHIP'::task_type_enum/, (on) =>
      on.orders.pickLine(w.tenantId, sale, pick),
    );
    const ship = { commandId: randomUUID(), allowPartial: false, performedBy: by };
    await failThenRetry(/UPDATE orders SET status = 'SHIPPED'/, (on) =>
      on.orders.shipOrder(w.tenantId, sale, ship),
    );

    const countId = randomUUID();
    const sheet = await api.counts.create(w.tenantId, by, {
      commandId: countId,
      warehouseId: w.warehouseId,
    });
    const ref = { tenantId: w.tenantId, warehouseId: w.warehouseId, countId };
    await api.counts.record(ref, by, [
      { lineId: sheet.items[0].id, countedQuantity: 1, expectedQuantity: 2 },
    ]);
    await failThenRetry(/UPDATE stock_counts SET status = 'CLOSED'/, (on) =>
      on.counts.close(ref, by),
    );
    expect(await assertLedger(w)).toBe(1);
    expect(await openTasks(w, 'SHIP')).toHaveLength(0);
  }, 60000);

  it('cancelling an order gives the stock back and closes its tasks', async () => {
    const w = await world();
    await receive(w, 5, {});
    const sale = await order(w, OrderType.OUTBOUND, [5]);
    await confirm(w, sale);
    await api.orders.transitionStatus(w.tenantId, sale, OrderStatus.CANCELLED, w.manager.sub);
    expect(await openTasks(w, 'PICK')).toHaveLength(0);
    expect(
      (
        await ds.query(`SELECT reserved_quantity AS r FROM inventory_items WHERE tenant_id = $1`, [
          w.tenantId,
        ])
      )[0].r,
    ).toBe(0);
    await assertLedger(w);
  });

  const close = (w: World, id: string) => api.orders.closeRemainder(w.tenantId, id, w.manager.sub);
  const cancel = (w: World, id: string) =>
    api.orders.transitionStatus(w.tenantId, id, OrderStatus.CANCELLED, w.manager.sub);

  it('a partly received supply is closed with its shortage, not cancelled; the last receipt completes a supply', async () => {
    const w = await world();
    const supply = await order(w, OrderType.INBOUND, [6, 4]);
    await confirm(w, supply);
    await expect(close(w, supply)).rejects.toMatchObject({ status: 422 }); // nothing received: cancel it
    const lines: Array<{ id: string; n: number }> = await ds.query(
      `SELECT id, requested_quantity AS n FROM order_items WHERE order_id = $1 ORDER BY requested_quantity`,
      [supply],
    );
    const part = (orderId: string, line: string, actualQuantity: number) =>
      api.orders.receiveLine(w.tenantId, orderId, line, {
        commandId: randomUUID(),
        warehouseId: w.warehouseId,
        actualQuantity,
        performedBy: w.manager.sub,
      });
    await part(supply, lines[0].id, 4);
    await part(supply, lines[1].id, 1);
    expect(await orderStatus(supply)).toBe('CONFIRMED');
    await expect(cancel(w, supply)).rejects.toThrow(/уже принято 5 шт/);
    expect(await close(w, supply)).toMatchObject({ status: 'DELIVERED' });
    expect(
      await ds.query(
        `SELECT accepted, discrepancy FROM inbound_receipts WHERE order_id = $1 AND closes_line`,
        [supply],
      ),
    ).toEqual([{ accepted: 0, discrepancy: 5 }]);
    expect(await openTasks(w, 'RECEIVE')).toHaveLength(0);
    expect((await openTasks(w, 'PUT_AWAY')).length).toBeGreaterThan(0); // received goods still need a place
    await expect(part(supply, lines[1].id, 1)).rejects.toThrow(/завершена/);
    await expect(close(w, supply)).rejects.toMatchObject({ status: 422 });
    await expect(cancel(w, supply)).rejects.toMatchObject({ status: 422 });

    const whole = await order(w, OrderType.INBOUND, [2]);
    await confirm(w, whole);
    const [line] = await ds.query(`SELECT id FROM order_items WHERE order_id = $1`, [whole]);
    await part(whole, line.id, 2);
    expect(await orderStatus(whole)).toBe('DELIVERED');
    expect(await assertLedger(w)).toBe(7);
  });

  it('a partly shipped order is closed as shipped, not cancelled, and frees the rest', async () => {
    const w = await world();
    await receive(w, 5, {});
    const sale = await order(w, OrderType.OUTBOUND, [5]);
    await confirm(w, sale);
    await expect(close(w, sale)).rejects.toMatchObject({ status: 422 }); // nothing shipped: cancel it
    await api.orders.transitionStatus(w.tenantId, sale, OrderStatus.IN_PICKING, w.manager.sub);
    await api.orders.pickLine(w.tenantId, sale, {
      commandId: randomUUID(),
      barcode: 'MILK',
      quantity: 3,
      performedBy: w.manager.sub,
    });
    await api.orders.shipOrder(w.tenantId, sale, {
      commandId: randomUUID(),
      allowPartial: true,
      quantity: 2,
      performedBy: w.manager.sub,
    });
    await expect(cancel(w, sale)).rejects.toThrow(/уже отгружено 2 шт/);
    const both = await Promise.allSettled([close(w, sale), close(w, sale)]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const [row] = await ds.query(
      `SELECT status, shipped_at = (SELECT MAX(created_at) FROM order_shipments WHERE order_id = $1) AS same,
              (SELECT SUM(reserved_quantity)::int FROM inventory_items WHERE tenant_id = $2) AS held
       FROM orders WHERE id = $1`,
      [sale, w.tenantId],
    );
    expect(row).toEqual({ status: 'SHIPPED', same: true, held: 0 });
    expect([...(await openTasks(w, 'PICK')), ...(await openTasks(w, 'SHIP'))]).toHaveLength(0);
    expect(await assertLedger(w)).toBe(3);
  });

  it('the migration completes the supplies received before the rule, and only them', async () => {
    const w = await world();
    const [full, partly, empty] = [
      await order(w, OrderType.INBOUND, [2]),
      await order(w, OrderType.INBOUND, [2]),
      await order(w, OrderType.INBOUND, [2]),
    ];
    for (const id of [full, partly, empty]) await confirm(w, id);
    for (const [id, accepted] of [
      [full, 2],
      [partly, 1],
    ])
      await ds.query(
        `INSERT INTO inbound_receipts (id, tenant_id, order_id, order_item_id, expected_quantity, accepted, discrepancy, created_at)
         SELECT gen_random_uuid(), tenant_id, order_id, id, 2, $2::int, 2 - $2::int, '2026-12-01T10:00:00Z' FROM order_items WHERE order_id = $1`,
        [id, accepted],
      );
    const runner = ds.createQueryRunner();
    await runner.startTransaction();
    try {
      await new CompleteReceivedSupplies1710000000210().up(runner);
      const found = await runner.query(
        `SELECT id, status, delivered_at FROM orders WHERE tenant_id = $1`,
        [w.tenantId],
      );
      const by = new Map(found.map((o: { id: string }) => [o.id, o]));
      expect(by.get(full)).toMatchObject({
        status: 'DELIVERED',
        delivered_at: new Date('2026-12-01T10:00:00Z'),
      });
      expect([partly, empty].map((id) => (by.get(id) as { status: string }).status)).toEqual([
        'CONFIRMED',
        'CONFIRMED',
      ]);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it('a cell is occupied while goods lie in it, whatever took the last unit', async () => {
    const w = await world();
    // What an installation has from before: the old column says "occupied" for every cell.
    await ds.query(`UPDATE cells SET is_occupied = true WHERE tenant_id = $1`, [w.tenantId]);
    expect(await occupiedCells(w)).toEqual([]);
    const lot = await receive(w, 5, { lotNumber: 'A' });
    expect(await occupiedCells(w)).toEqual(['A-1']);

    const sell = async (quantity: number) => {
      const id = await order(w, OrderType.OUTBOUND, [quantity]);
      await confirm(w, id);
      await api.orders.transitionStatus(w.tenantId, id, OrderStatus.IN_PICKING, w.manager.sub);
      const by = { commandId: randomUUID(), performedBy: w.manager.sub };
      await api.orders.pickLine(w.tenantId, id, { ...by, barcode: 'MILK', quantity });
      return () => api.orders.shipOrder(w.tenantId, id, { ...by, allowPartial: false });
    };
    const move = (inventoryItemId: string, type: MovementType, quantity: number, cell?: string) =>
      api.inventory.move(w.tenantId, w.manager.sub, {
        inventoryItemId,
        warehouseId: w.warehouseId,
        type,
        quantity,
        toCellId: cell && w.cells[cell],
      });
    await (
      await sell(2)
    )();
    expect(await occupiedCells(w)).toEqual(['A-1']);
    await move(lot, MovementType.TRANSFER, 1, 'A-2');
    expect(await occupiedCells(w)).toEqual(['A-1', 'A-2']);
    await move(lot, MovementType.TRANSFER, 2, 'A-2');
    expect(await occupiedCells(w)).toEqual(['A-2']);

    // The last units leave by two shipments at once.
    const ships = await Promise.all([sell(1), sell(2)]);
    await Promise.all(ships.map((ship) => ship()));
    expect(await occupiedCells(w)).toEqual([]);

    // The last unit leaves while another arrives.
    const last = await receive(w, 1, { lotNumber: 'B' }, w.cells['A-3']);
    await Promise.all([
      move(last, MovementType.OUTBOUND, 1),
      receive(w, 1, { lotNumber: 'C' }, w.cells['A-3']),
    ]);
    expect(await occupiedCells(w)).toEqual(['A-3']);
    expect(await assertLedger(w)).toBe(1);
  }, 60000);

  it('goods found by a count and a change of the zone type wait for each other', async () => {
    const w = await world();
    const item = await receive(w, 1, {});
    const adjust = (actualQuantity: number, expectedQuantity: number) => ({
      tenantId: w.tenantId,
      warehouseId: w.warehouseId,
      inventoryItemId: item,
      expectedQuantity,
      actualQuantity,
      reason: 'count',
      performedBy: w.manager.sub,
    });
    await ds.transaction((m) => applyStockAdjustment(m, adjust(0, 1)));
    const runner = ds.createQueryRunner();
    await runner.startTransaction();
    try {
      await applyStockAdjustment(runner.manager, adjust(3, 0));
      const change = api.warehouses
        .updateZone(w.tenantId, w.warehouseId, w.zones.STO, { type: ZoneType.COLD })
        .catch((error: unknown) => error);
      const first = await Promise.race([
        change,
        new Promise((done) => setTimeout(() => done('waits'), 300)),
      ]);
      expect(first).toBe('waits');
      await runner.commitTransaction();
      expect(await change).toMatchObject({ status: 409 });
    } finally {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it('a zone keeps its type while goods lie in it', async () => {
    const w = await world();
    const change = (zone: string, dto: { name?: string; type?: ZoneType }) =>
      api.warehouses.updateZone(w.tenantId, w.warehouseId, w.zones[zone], dto);
    await receive(w, 5, {}); // into A-1 of STO
    await expect(change('STO', { type: ZoneType.COLD })).rejects.toMatchObject({ status: 409 });
    expect(await change('STO', { name: 'Main', type: ZoneType.STORAGE })).toMatchObject({
      name: 'Main',
    });
    expect(await change('RCV', { type: ZoneType.COLD })).toMatchObject({ type: 'COLD' });
    // An emptied balance row does not hold the type.
    await ds.query(`UPDATE inventory_items SET quantity = 0 WHERE tenant_id = $1`, [w.tenantId]);
    expect(await change('STO', { type: ZoneType.COLD })).toMatchObject({ type: 'COLD' });
  });

  it('a count refuses stock that changed after it was seen, and posts none of the lines', async () => {
    const w = await world();
    const first = await receive(w, 5, { lotNumber: 'A' });
    await receive(w, 5, { lotNumber: 'B' }, w.cells['A-2']);
    const countId = randomUUID();
    const sheet = await api.counts.create(w.tenantId, w.manager.sub, {
      commandId: countId,
      warehouseId: w.warehouseId,
    });
    const ref = { tenantId: w.tenantId, warehouseId: w.warehouseId, countId };
    const entries = sheet.items.map((l) => ({
      lineId: l.id,
      countedQuantity: 4,
      expectedQuantity: 5,
    }));
    await expect(api.counts.record(ref, w.worker.sub, entries)).rejects.toMatchObject({
      status: 403,
    });
    await api.counts.record(ref, w.manager.sub, entries);
    await api.inventory.move(w.tenantId, w.manager.sub, {
      warehouseId: w.warehouseId,
      inventoryItemId: first,
      type: 'TRANSFER',
      quantity: 1,
      fromCellId: w.cells['A-1'],
      toCellId: w.cells['A-3'],
    } as never);
    await expect(api.counts.close(ref, w.manager.sub)).rejects.toMatchObject({ status: 409 });
    expect(await assertLedger(w)).toBe(10);
    expect((await api.counts.cancel(ref, w.manager.sub)).status).toBe('CANCELLED');
  });

  it('the unit in the product card cannot change while the product is in stock', async () => {
    const w = await world();
    const unit = async () =>
      (await ds.query(`SELECT name, unit FROM products WHERE id = $1`, [w.productId]))[0];
    const edit = (dto: object) =>
      api.inventory.updateProduct(w.tenantId, w.productId, dto as never);
    await edit({ unit: 'KG' }); // not received yet
    const item = await receive(w, 5, {});
    await expect(edit({ name: 'Other', unit: 'BOX' })).rejects.toMatchObject({ status: 409 });
    expect(await unit()).toEqual({ name: 'Milk', unit: 'KG' });
    // The form always sends the unit: the same one is not a change.
    await edit({ name: 'Milk 1 l', unit: 'KG' });
    expect(await unit()).toEqual({ name: 'Milk 1 l', unit: 'KG' });

    await ds.query(`UPDATE inventory_items SET quantity = 0 WHERE id = $1`, [item]);
    const receipt = ds.createQueryRunner();
    await receipt.startTransaction();
    await receipt.query(`UPDATE inventory_items SET quantity = 5 WHERE id = $1`, [item]);
    const late = edit({ unit: 'BOX' }).catch((e: { status: number }) => e.status);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await receipt.commitTransaction();
    await receipt.release();
    expect(await late).toBe(409);
    await ds.query(`UPDATE inventory_items SET quantity = 0 WHERE id = $1`, [item]);
    await edit({ unit: 'BOX' });
    expect((await unit()).unit).toBe('BOX');
    await ds.query(`UPDATE inventory_items SET quantity = 5 WHERE id = $1`, [item]);
    await assertLedger(w);
  });

  it('a scan finds an article saved with spaces around it, unless two products share it', async () => {
    const w = await world();
    await receive(w, 5, {});
    await ds.query(`UPDATE products SET sku = '  OLD-1 ', barcode = NULL WHERE id = $1`, [
      w.productId,
    ]);
    const scan = async (code: string) =>
      (await api.inventory.scan(w.tenantId, code, w.warehouseId)).product?.id;
    expect([await scan('old-1'), await scan('  OLD-1 ')]).toEqual([w.productId, w.productId]);
    const id = await order(w, OrderType.OUTBOUND, [2]);
    await confirm(w, id);
    await api.orders.transitionStatus(w.tenantId, id, OrderStatus.IN_PICKING, w.manager.sub);
    const pick = () =>
      api.orders.pickLine(w.tenantId, id, {
        commandId: randomUUID(),
        barcode: 'OLD-1',
        quantity: 1,
      } as never);
    await pick();

    const [exact] = await ds.query(
      `INSERT INTO products (tenant_id, sku, name) VALUES ($1, 'OLD-1', 'Exact') RETURNING id`,
      [w.tenantId],
    );
    expect(await scan('OLD-1')).toBe(exact.id);
    await expect(pick()).rejects.toMatchObject({ status: 422 });
    await ds.query(`UPDATE products SET sku = 'OLD-1 ' WHERE id = $1`, [exact.id]);
    await expect(scan('OLD-1')).rejects.toMatchObject({ status: 404 });
    await assertLedger(w);
  });

  it('goods reserved for another order cannot be picked, and a cancelled order cannot be revived', async () => {
    const w = await world();
    const soon = await receive(w, 5, { lotNumber: 'SOON', expiryDate: '2099-01-31' });
    await receive(w, 5, { lotNumber: 'LATE', expiryDate: '2099-12-31' }, w.cells['A-2']);
    const first = await order(w, OrderType.OUTBOUND, [5]); // FEFO holds the whole SOON lot
    const second = await order(w, OrderType.OUTBOUND, [5]);
    for (const id of [first, second]) {
      await confirm(w, id);
      await api.orders.transitionStatus(w.tenantId, id, OrderStatus.IN_PICKING, w.manager.sub);
    }
    const pick = (orderId: string, inventoryItemId: string) =>
      api.orders.pickLine(w.tenantId, orderId, {
        commandId: randomUUID(),
        barcode: 'MILK',
        quantity: 5,
        inventoryItemId,
      } as never);
    await expect(pick(second, soon)).rejects.toMatchObject({ status: 422 });
    await pick(first, soon);

    // The status was read before the cancellation of a parallel request.
    const repository = new OrderRepository(ds.getRepository(Order));
    const stale = {
      ...(await repository.findById(second, w.tenantId)),
      status: OrderStatus.CONFIRMED,
    };
    await api.orders.transitionStatus(w.tenantId, second, OrderStatus.CANCELLED, w.manager.sub);
    const orders = new OrdersService(
      { findById: async () => stale } as never,
      {} as never,
      { publish: jest.fn() } as never,
      new CommandScopeService(ds),
      ds,
    );
    await expect(
      orders.transitionStatus(w.tenantId, second, OrderStatus.IN_PICKING, w.manager.sub),
    ).rejects.toMatchObject({ status: 409 });
    expect(await orderStatus(second)).toBe('CANCELLED');
    await assertLedger(w);
  });

  it('an expired lot is not reserved, a lot on its last day is', async () => {
    const w = await world();
    // 14 hours ahead of UTC and 11 behind: the day is the organization's, not the server's.
    await ds.query(`UPDATE tenants SET time_zone = 'Pacific/Kiritimati' WHERE id = $1`, [
      w.tenantId,
    ]);
    const [{ today, yesterday }] = await ds.query(
      `SELECT d::text AS today, (d - 1)::text AS yesterday
       FROM (SELECT (now() AT TIME ZONE 'Pacific/Kiritimati')::date AS d) x`,
    );
    const old = await receive(w, 5, { lotNumber: 'OLD', expiryDate: yesterday });
    const last = await receive(w, 5, { lotNumber: 'LAST', expiryDate: today });

    const tooMuch = await order(w, OrderType.OUTBOUND, [6]);
    await expect(confirm(w, tooMuch)).rejects.toThrow(/истёкшим сроком/);
    const sale = await order(w, OrderType.OUTBOUND, [5]);
    await confirm(w, sale);
    const held = await ds.query(
      `SELECT id, reserved_quantity::int AS held FROM inventory_items WHERE tenant_id = $1 AND quantity > 0`,
      [w.tenantId],
    );
    expect(held).toEqual(
      expect.arrayContaining([
        { id: old, held: 0 },
        { id: last, held: 5 },
      ]),
    );
    await assertLedger(w);
  });

  it('one supply line is received in several lots, from the web and the terminal', async () => {
    const w = await world();
    const supply = await order(w, OrderType.INBOUND, [10]);
    await confirm(w, supply);
    const [line] = await ds.query(`SELECT id FROM order_items WHERE order_id = $1`, [supply]);
    const web = (actualQuantity: number, lotNumber: string, more: object = {}) =>
      api.orders.receiveLine(w.tenantId, supply, line.id, {
        commandId: randomUUID(),
        warehouseId: w.warehouseId,
        actualQuantity,
        lotNumber,
        performedBy: w.manager.sub,
        ...more,
      });
    const commandId = randomUUID();
    expect(await web(4, 'A', { commandId })).toMatchObject({ received: 4, discrepancy: 6 });
    expect(await web(4, 'A', { commandId })).toMatchObject({ received: 4, accepted: 0 });
    let [task] = await openTasks(w, 'RECEIVE');
    expect(task.quantity).toBe(6);

    // The terminal takes the next lot; the rest stays as a task.
    expect(
      await scanTask(w.worker, task.id, { cellId: w.cells['A-1'], quantity: 3, lotNumber: 'B' }),
    ).toMatchObject({ outcome: 'APPLIED' });
    const rest = await openTasks(w, 'RECEIVE');
    expect(rest.map((t) => t.quantity)).toEqual([3]);
    [task] = rest;

    await expect(web(4, 'C')).rejects.toThrow(/осталось принять 3/);
    // Two units come, the third never will.
    expect(await web(2, 'C', { closeLine: true })).toMatchObject({ received: 9, discrepancy: 1 });
    expect(await openTasks(w, 'RECEIVE')).toEqual([]);
    const lots = await ds.query(
      `SELECT lot_number AS lot, quantity FROM inventory_items WHERE tenant_id = $1 ORDER BY 1`,
      [w.tenantId],
    );
    expect(lots).toEqual([
      { lot: 'A', quantity: 4 },
      { lot: 'B', quantity: 3 },
      { lot: 'C', quantity: 2 },
    ]);
    expect(await assertLedger(w)).toBe(9);
  });

  it('the database refuses to overload a cell; a count may record what already lies there', async () => {
    const w = await world();
    await ds.query(`UPDATE products SET weight = 2 WHERE id = $1`, [w.productId]);
    await ds.query(`UPDATE cells SET max_weight = 10 WHERE id = $1`, [w.cells['A-1']]);
    const item = await receive(w, 3, {});
    const set = (sql: string, params: unknown[]) => ds.query(sql, params);
    const add = `UPDATE inventory_items SET quantity = quantity + $2 WHERE id = $1`;
    await expect(set(add, [item, 3])).rejects.toMatchObject({ code: 'IV002' });
    await expect(
      set(
        `INSERT INTO inventory_items (tenant_id, warehouse_id, product_id, cell_id, quantity, lot_number)
         VALUES ($1,$2,$3,$4,3,'X')`,
        [w.tenantId, w.warehouseId, w.productId, w.cells['A-1']],
      ),
    ).rejects.toMatchObject({ code: 'IV002' });
    // Two writers at once: 3 + 1 + 1 fits, 3 + 1 + 1 + 1 does not.
    const at = (lot: string) =>
      set(
        `INSERT INTO inventory_items (tenant_id, warehouse_id, product_id, cell_id, quantity, lot_number)
         VALUES ($1,$2,$3,$4,1,$5) RETURNING id`,
        [w.tenantId, w.warehouseId, w.productId, w.cells['A-1'], lot],
      );
    const race = await Promise.allSettled(['1', '2', '3'].map(at));
    expect(race.filter((r) => r.status === 'fulfilled')).toHaveLength(2);

    await api.inventory.adjust(w.tenantId, w.manager.sub, {
      inventoryItemId: item,
      warehouseId: w.warehouseId,
      expectedQuantity: 3,
      actualQuantity: 7,
      reason: 'count',
    } as never);
    await expect(set(add, [item, 1])).rejects.toMatchObject({ code: 'IV002' });
    await set(add, [item, -1]); // still overloaded, but goods may leave
  });

  describe('size of the goods and of the cell', () => {
    const resize = (id: string, sides: Array<number | null>) =>
      ds.query(`UPDATE cells SET length_cm = $2, width_cm = $3, height_cm = $4 WHERE id = $1`, [
        id,
        ...sides,
      ]);
    const measure = (w: World, attributes: Record<string, unknown>) =>
      api.inventory.updateProduct(w.tenantId, w.productId, { attributes });
    const put = (w: World, quantity: number, lot: string, cellId = w.cells['A-1']) =>
      ds.query(
        `INSERT INTO inventory_items (tenant_id, warehouse_id, product_id, cell_id, quantity, lot_number)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [w.tenantId, w.warehouseId, w.productId, cellId, quantity, lot],
      );
    const LONG = { dimensions: { length: 200, width: 30, height: 30 } };
    const REFUSAL = 'Товар 200×30×30 см не помещается в ячейку A-1: 50×50×50 см';

    it('refuses a long unit in every path, and leaves what already lies there alone', async () => {
      const w = await world();
      const here = await receive(w, 5, {});
      const there = await receive(w, 5, { lotNumber: 'B' }, w.cells['A-2']);
      await measure(w, LONG);
      expect(
        await api.warehouses.updateCellLimits(w.tenantId, w.warehouseId, w.zones.STO, {
          codeContains: 'A-1',
          lengthCm: 50,
          widthCm: 50,
          heightCm: 50,
        }),
      ).toEqual({ updated: 1 });

      await expect(receive(w, 1, { lotNumber: 'C' })).rejects.toMatchObject({
        status: 422,
        message: REFUSAL,
      });
      const move = (inventoryItemId: string, fromCellId: string, toCellId: string) =>
        push(w.manager, SyncOperationType.INVENTORY_MOVE, {
          inventoryItemId,
          warehouseId: w.warehouseId,
          type: MovementType.TRANSFER,
          quantity: 1,
          fromCellId,
          toCellId,
        });
      // The terminal gets a final answer, not a retry.
      expect(await move(there, w.cells['A-2'], w.cells['A-1'])).toMatchObject({
        outcome: 'REJECTED',
        error: { message: REFUSAL },
      });
      await expect(put(w, 1, 'X')).rejects.toMatchObject({ code: 'IV002', message: REFUSAL });

      // Goods that broke the rule before it existed: fewer, out of the cell, or counted.
      await ds.query(`UPDATE inventory_items SET quantity = quantity - 1 WHERE id = $1`, [here]);
      await ds.query(`UPDATE inventory_items SET quantity = quantity + 1 WHERE id = $1`, [there]);
      expect(await move(here, w.cells['A-1'], w.cells['A-2'])).toMatchObject({
        outcome: 'APPLIED',
      });
      await api.inventory.adjust(w.tenantId, w.manager.sub, {
        inventoryItemId: here,
        warehouseId: w.warehouseId,
        expectedQuantity: 3,
        actualQuantity: 9,
        reason: 'count',
      } as never);

      await resize(w.cells['A-1'], [50, null, 50]); // a missing side is not an error
      await put(w, 1, 'X');
    });

    it('two workers put goods into one cell at once: sizes, weight and volume hold together', async () => {
      const w = await world();
      await measure(w, { dimensions: { length: 30, width: 30, height: 40 } });
      await ds.query(`UPDATE products SET weight = 2 WHERE id = $1`, [w.productId]);
      await resize(w.cells['A-1'], [40, 30, 30]);
      await ds.query(`UPDATE cells SET max_weight = 10 WHERE id = $1`, [w.cells['A-1']]);
      const sources = await Promise.all(
        ['1', '2', '3', '4'].map((lotNumber) => receive(w, 2, { lotNumber }, w.cells['A-2'])),
      );
      const results = await Promise.all(
        sources.map((inventoryItemId) =>
          push(w.manager, SyncOperationType.INVENTORY_MOVE, {
            inventoryItemId,
            warehouseId: w.warehouseId,
            type: MovementType.TRANSFER,
            quantity: 2,
            fromCellId: w.cells['A-2'],
            toCellId: w.cells['A-1'],
          }),
        ),
      );
      expect(results.map((r) => r.outcome).sort()).toEqual([
        'APPLIED',
        'APPLIED',
        'REJECTED',
        'REJECTED',
      ]);
      // The same race past the services: one unit more fits, not two.
      const direct = await Promise.allSettled(['5', '6'].map((lot) => put(w, 1, lot)));
      expect(direct.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    });

    it('the database and the service give the same answer for any sizes', async () => {
      const w = await world();
      const side = () => [10, 20, 20.5, 30][Math.floor(Math.random() * 4)];
      const seen = new Set<boolean>();
      for (let i = 0; i < 150; i += 1) {
        const [length, width, height] = [side(), side(), side()];
        const attributes = {
          dimensions: { length, width, height: i % 10 === 0 ? String(height) : height },
          thisSideUp: i % 2 === 0,
        };
        const room = [side(), side(), i % 25 === 0 ? null : side()];
        await measure(w, attributes);
        await resize(w.cells['A-1'], room);
        const [length_cm, width_cm, height_cm] = room.map((v) => (v === null ? null : String(v)));
        const expected = sizeRefusal(
          productSize(attributes),
          cellSize({ length_cm, width_cm, height_cm }),
          'A-1',
        );
        const actual = await put(w, 1, `L${i}`).then(
          () => null,
          (e: Error) => e.message,
        );
        expect(actual).toBe(expected);
        seen.add(actual === null);
      }
      expect(seen.size).toBe(2);
      for (const dimensions of [null, 'x', [], { length: 'a', width: true, height: null }]) {
        await measure(w, { dimensions });
        await put(w, 1, `J${JSON.stringify(dimensions)}`);
      }
    });
  });

  it('a supply is received only in its own warehouse', async () => {
    const w = await world();
    const other = await api.warehouses.createWarehouse(w.tenantId, { name: 'Second', code: 'WH2' });
    const supply = await order(w, OrderType.INBOUND, [3]);
    await confirm(w, supply);
    const [line] = await ds.query(`SELECT id FROM order_items WHERE order_id = $1`, [supply]);
    await expect(
      api.orders.receiveLine(w.tenantId, supply, line.id, {
        commandId: randomUUID(),
        warehouseId: other.id,
        actualQuantity: 3,
        performedBy: w.manager.sub,
      } as never),
    ).rejects.toMatchObject({ status: 422 });
    expect(await assertLedger(w)).toBe(0);
  });

  it('a repeated web move with the same command id moves the goods once', async () => {
    const w = await world();
    const item = await receive(w, 5, {});
    const move = (quantity: number, commandId: string) =>
      api.inventory.move(w.tenantId, w.manager.sub, {
        commandId,
        warehouseId: w.warehouseId,
        inventoryItemId: item,
        type: 'TRANSFER',
        quantity,
        fromCellId: w.cells['A-1'],
        toCellId: w.cells['A-2'],
      } as never);
    const id = randomUUID();
    const [one, two] = await Promise.all([move(2, id), move(2, id)]);
    expect(one.id).toBe(two.id);
    await expect(move(1, id)).rejects.toMatchObject({ status: 409 });
    const [{ left }] = await ds.query(
      `SELECT quantity AS left FROM inventory_items WHERE id = $1`,
      [item],
    );
    expect(left).toBe(3);
  });

  it('a move task takes the lot it names, not another lot of the same product in the cell', async () => {
    const w = await world();
    await receive(w, 5, { lotNumber: 'LATE', expiryDate: '2099-12-31' });
    const soon = await receive(w, 5, { lotNumber: 'SOON', expiryDate: '2099-01-31' });
    const [{ id }] = await ds.query(
      `INSERT INTO tasks (id, tenant_id, warehouse_id, type, status, title, product_id, quantity, from_cell_id, to_cell_id, metadata)
       VALUES (gen_random_uuid(),$1,$2,'REPLENISH','PENDING','Move',$3,2,$4,$5,$6) RETURNING id`,
      [
        w.tenantId,
        w.warehouseId,
        w.productId,
        w.cells['A-1'],
        w.cells['A-3'],
        { lotNumber: 'SOON', expiryDate: '2099-01-31' },
      ],
    );
    expect(
      await scanTask(w.worker, id, { productId: w.productId, cellId: w.cells['A-3'], quantity: 2 }),
    ).toMatchObject({ outcome: 'APPLIED' });
    const [{ left }] = await ds.query(
      `SELECT quantity AS left FROM inventory_items WHERE id = $1`,
      [soon],
    );
    expect(left).toBe(3);
  });

  it('movement history filters by day, employee, product and zone', async () => {
    const w = await world();
    const other = await api.inventory.createProduct(w.tenantId, { sku: 'TEA', name: 'Tea' });
    const item = await receive(w, 5, {}, w.cells.DOCK);
    await api.orders.placeReceipt(w.tenantId, w.warehouseId, item, w.cells['A-1'], w.worker.sub);
    // 23:30 UTC is already the next day in Moscow.
    await ds.query(
      `UPDATE inventory_movements SET created_at = '2026-03-01T23:30:00Z' WHERE tenant_id = $1 AND type = 'INBOUND'`,
      [w.tenantId],
    );
    const list = async (filter: Record<string, string>) =>
      (
        await api.inventory.listMovements(w.tenantId, { warehouseId: w.warehouseId, ...filter })
      ).items.map((m) => m.type);

    expect(await list({ performedBy: w.worker.sub })).toEqual(['TRANSFER']);
    expect(await list({ productId: other.id })).toEqual([]);
    expect(await list({ zoneId: w.zones.RCV })).toEqual(['TRANSFER', 'INBOUND']);
    expect(await list({ zoneId: w.zones.STO })).toEqual(['TRANSFER']);
    const day = { start: '2026-03-02', endExclusive: '2026-03-03' };
    expect(await list({ ...day, timezone: 'Europe/Moscow' })).toEqual(['INBOUND']);
    expect(await list({ ...day, timezone: 'UTC' })).toEqual([]);
    await expect(list({ start: '02.03.2026' })).rejects.toMatchObject({ status: 422 });
    await expect(list({ start: '2026-03-02', timezone: 'Mars/Base' })).rejects.toMatchObject({
      status: 422,
    });
    const [move] = (
      await api.inventory.listMovements(w.tenantId, { warehouseId: w.warehouseId, limit: 1 })
    ).items;
    expect(move).toMatchObject({
      sku: 'MILK',
      fromCellCode: 'DOCK',
      toCellCode: 'A-1',
      performerName: 'WORKER Test',
    });
  });

  it('pull gives the codes and stock of the own open tasks only, and only in allowed warehouses', async () => {
    const w = await world();
    await receive(w, 5, { lotNumber: 'L1' });
    const pull = async (user: JwtPayload) => (await api.sync.pull(user, {})).taskData as TaskData;
    expect(await pull(w.worker)).toEqual({
      hash: expect.any(String),
      truncated: false,
      products: [],
      cells: [],
      stock: [],
    });

    const sale = await order(w, OrderType.OUTBOUND, [2]);
    await confirm(w, sale);
    const [pick] = await openTasks(w, 'PICK');
    await take(w.worker, pick.id);
    const picking = await pull(w.worker);
    expect(picking.products).toEqual([
      expect.objectContaining({ sku: 'MILK', barcode: '4601234567893' }),
    ]);
    expect(picking.cells.map((c) => c.code)).toEqual(['A-1']);
    expect(picking.stock).toEqual([
      expect.objectContaining({
        cellCode: 'A-1',
        lotNumber: 'L1',
        quantity: 5,
        reservedQuantity: 2,
      }),
    ]);

    // The saved copy is not sent again until it changes.
    const again = async () =>
      (await api.sync.pull(w.worker, { taskDataHash: picking.hash })).taskData;
    expect(await again()).toBeNull();

    const supply = await order(w, OrderType.INBOUND, [5]);
    await confirm(w, supply);
    await take(w.worker, (await openTasks(w, 'RECEIVE'))[0].id);
    expect(await again()).toMatchObject({ truncated: false });
    // The receipt has no fixed cell, so any active cell of the warehouse may be scanned; the task cell is first.
    expect((await pull(w.worker)).cells.map((c) => c.code)).toEqual(['A-1', 'A-2', 'A-3', 'DOCK']);

    expect((await pull(w.manager)).stock).toEqual([]);
    const restricted = { ...w.worker, read_warehouses: [randomUUID()] } as unknown as JwtPayload;
    expect((await pull(restricted)).cells).toEqual([]);
  });

  it('a shortage, a surplus and a refusal all stay in the receipt history', async () => {
    const w = await world();
    const supply = await order(w, OrderType.INBOUND, [5, 5, 5]);
    await confirm(w, supply);
    const lines: Array<{ id: string }> = await ds.query(
      `SELECT id FROM order_items WHERE order_id = $1 ORDER BY id`,
      [supply],
    );
    const web = (lineId: string, actualQuantity: number, more: object = {}) =>
      api.orders.receiveLine(w.tenantId, supply, lineId, {
        commandId: randomUUID(),
        warehouseId: w.warehouseId,
        actualQuantity,
        performedBy: w.manager.sub,
        ...more,
      });
    const taskOf = async (lineId: string) =>
      (await openTasks(w, 'RECEIVE')).find((t) => t.metadata.orderItemId === lineId)!;
    const [short, over, refused] = lines.map((l) => l.id);

    // Web: three came, the other two never will. The line takes nothing more, from any device.
    const commandId = randomUUID();
    const close = { commandId, closeLine: true, lotNumber: 'L1', expiryDate: '2099-01-31' };
    expect(await web(short, 3, close)).toMatchObject({ accepted: 3, discrepancy: 2 });
    expect(await web(short, 3, close)).toMatchObject({ accepted: 0, received: 3, discrepancy: 2 });
    expect(await taskOf(short)).toBeUndefined();
    await expect(web(short, 2)).rejects.toThrow(/закрыта с недостачей/);
    await expect(web(over, 3, { commandId })).rejects.toThrow(/already used/);

    // Terminal: seven came instead of five. The surplus is accepted once, with the line.
    const surplus = { cellId: w.cells.DOCK, quantity: 7 };
    expect(await scanTask(w.worker, (await taskOf(over)).id, surplus)).toMatchObject({
      outcome: 'APPLIED',
    });
    await expect(web(over, 1)).rejects.toThrow(/уже принята/);

    // Terminal: four came, then the worker refuses the rest.
    expect(
      await scanTask(w.worker, (await taskOf(refused)).id, { cellId: w.cells.DOCK, quantity: 4 }),
    ).toMatchObject({ outcome: 'APPLIED' });
    const rest = await taskOf(refused);
    expect(rest.quantity).toBe(1);
    await take(w.worker, rest.id);
    const op = randomUUID();
    const fail = { taskId: rest.id, notes: 'Недостача количества' };
    expect(await push(w.worker, SyncOperationType.TASK_FAIL, fail, op)).toMatchObject({
      outcome: 'APPLIED',
    });
    expect(await push(w.worker, SyncOperationType.TASK_FAIL, fail, op)).toMatchObject({
      outcome: 'DUPLICATE',
    });
    expect(await openTasks(w, 'RECEIVE')).toEqual([]);

    const history = await api.orders.listReceipts(w.tenantId, supply);
    const row = (accepted: number, discrepancy: number, more: object = {}) =>
      expect.objectContaining({ sku: 'MILK', expectedQuantity: 5, accepted, discrepancy, ...more });
    expect(history).toEqual([
      row(3, 2, {
        closesLine: true,
        lotNumber: 'L1',
        expiryDate: '2099-01-31',
        performedByName: 'MANAGER Test',
        createdAt: expect.any(Date),
      }),
      row(7, -2, { closesLine: false, performedByName: 'WORKER Test' }),
      row(4, 1),
      row(0, 1, { note: 'Недостача количества', performedByName: 'WORKER Test', lotNumber: null }),
    ]);
    // A refusal may mean a full cell, not a shortage: a manager can still receive the unit.
    expect(await web(refused, 1)).toMatchObject({ received: 5, discrepancy: 0 });
    expect(await assertLedger(w)).toBe(15);

    const other = await world();
    await expect(api.orders.listReceipts(other.tenantId, supply)).rejects.toMatchObject({
      status: 404,
    });
  });

  it('nobody is given, offered or lets themselves take a task they could not finish', async () => {
    const w = await world();
    const attach = (user: JwtPayload, warehouseId: string) =>
      ds.query(
        `INSERT INTO employee_warehouses (tenant_id, user_id, warehouse_id) VALUES ($1,$2,$3)`,
        [w.tenantId, user.sub, warehouseId],
      );
    const actor = (user: JwtPayload) => ({ id: user.sub, tenantId: w.tenantId, role: user.role });
    const create = (type: TaskType, warehouseId = w.warehouseId, assignedTo?: string) =>
      api.tasks.createTask(actor(w.manager), { warehouseId, type, title: type, assignedTo });
    const assign = (taskId: string, user: JwtPayload) =>
      api.tasks.assignTask(actor(w.manager), taskId, { userId: user.sub });
    const claim = (taskId: string, user: JwtPayload) => api.tasks.claimTask(actor(user), taskId);
    await attach(w.worker, w.warehouseId);
    await attach(w.manager, w.warehouseId);

    const count = await create(TaskType.COUNT);
    const ship = await create(TaskType.SHIP);
    for (const { id, type } of [count, ship]) {
      await expect(assign(id, w.worker)).rejects.toThrow(/Роль сотрудника/);
      await expect(create(type, w.warehouseId, w.worker.sub)).rejects.toThrow(/Роль сотрудника/);
      await expect(claim(id, w.worker)).rejects.toMatchObject({ status: 403 });
      await expect(api.tasks.getTask(actor(w.worker), id)).rejects.toMatchObject({ status: 403 });
    }
    // The queue has only those two, so there is nothing to offer to the worker.
    await expect(api.tasks.autoAssign(actor(w.worker), w.warehouseId)).rejects.toMatchObject({
      status: 404,
    });
    const pick = await create(TaskType.PICK);
    expect(await api.tasks.autoAssign(actor(w.worker), w.warehouseId)).toMatchObject({
      id: pick.id,
    });
    expect(await assign(count.id, w.manager)).toMatchObject({ status: 'ASSIGNED' });

    // Another warehouse of the same organisation.
    const second = await api.warehouses.createWarehouse(w.tenantId, { name: 'Two', code: 'W2' });
    const far = await create(TaskType.PICK, second.id);
    await expect(assign(far.id, w.worker)).rejects.toMatchObject({ status: 422 });
    await expect(claim(far.id, w.worker)).rejects.toMatchObject({ status: 422 });
    await expect(api.tasks.autoAssign(actor(w.worker), second.id)).rejects.toMatchObject({
      status: 422,
    });
    await expect(create(TaskType.PICK, second.id, w.worker.sub)).rejects.toMatchObject({
      status: 422,
    });

    // The live role decides, not the one in the token; a read-only login works on nothing.
    await ds.query(`UPDATE users SET role = 'WORKER' WHERE id = $1`, [w.manager.sub]);
    await expect(claim(ship.id, w.manager)).rejects.toMatchObject({ status: 403 });
    await ds.query(`UPDATE users SET can_write = false WHERE id = $1`, [w.worker.sub]);
    const free = await create(TaskType.PUT_AWAY);
    await expect(claim(free.id, w.worker)).rejects.toThrow(/только на просмотр/);
    await ds.query(`UPDATE users SET can_write = true WHERE id = $1`, [w.worker.sub]);

    // A manager assigns what a worker claims at the same moment: one of them wins.
    const results = await Promise.allSettled([
      assign(free.id, w.manager),
      claim(free.id, w.worker),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  });

  it('an order edited while it is being confirmed never gets a line without a reserve or two reserves', async () => {
    const w = await world();
    await receive(w, 100, {});
    for (let round = 0; round < 6; round += 1) {
      const sale = await order(w, OrderType.OUTBOUND, [2, 3]);
      const [first] = await ds.query(`SELECT id FROM order_items WHERE order_id = $1 LIMIT 1`, [
        sale,
      ]);
      await Promise.allSettled([
        api.orders.updateOrder(w.tenantId, sale, { notes: 'edited' }),
        api.orders.addItem(w.tenantId, sale, { productId: w.productId, requestedQuantity: 1 }),
        confirm(w, sale),
        api.orders.removeItem(w.tenantId, sale, first.id),
      ]);
      await confirm(w, sale).catch(() => undefined); // the edit may have made the first one retry
      expect(await orderStatus(sale)).toBe('CONFIRMED');
      const [sums] = await ds.query(
        `SELECT (SELECT SUM(requested_quantity)::int FROM order_items WHERE order_id = $1) AS wanted,
                (SELECT SUM(quantity)::int FROM order_reservations WHERE order_id = $1 AND NOT released) AS held`,
        [sale],
      );
      expect(sums.held).toBe(sums.wanted);
      await assertLedger(w);
    }
  }, 60000);

  it('all writers of stock at once: the books balance and no reserve is taken away', async () => {
    const w = await world();
    const lots = [
      await receive(w, 30, { lotNumber: 'A' }),
      await receive(w, 30, { lotNumber: 'B' }, w.cells['A-2']),
    ];
    const sales = await Promise.all([10, 10].map((n) => order(w, OrderType.OUTBOUND, [n])));
    for (const id of sales) await confirm(w, id);

    const move = (inventoryItemId: string, type: MovementType, quantity: number, cell?: string) =>
      api.inventory.move(w.tenantId, w.manager.sub, {
        inventoryItemId,
        warehouseId: w.warehouseId,
        type,
        quantity,
        toCellId: cell && w.cells[cell],
      });
    const adjust = async (inventoryItemId: string, delta: number) => {
      const [row] = await ds.query(`SELECT quantity FROM inventory_items WHERE id = $1`, [
        inventoryItemId,
      ]);
      return api.inventory.adjust(w.tenantId, w.manager.sub, {
        inventoryItemId,
        warehouseId: w.warehouseId,
        expectedQuantity: row.quantity,
        delta,
        reason: 'race',
      });
    };
    const pick = (orderId: string) =>
      api.orders.pickLine(w.tenantId, orderId, {
        commandId: randomUUID(),
        barcode: 'MILK',
        quantity: 5,
        performedBy: w.manager.sub,
      });
    const results = await Promise.allSettled([
      ...lots.flatMap((lot) => [
        move(lot, MovementType.OUTBOUND, 9), // the way MICRO issues goods
        move(lot, MovementType.OUTBOUND, 9),
        move(lot, MovementType.OUTBOUND, 9),
        move(lot, MovementType.TRANSFER, 8, 'A-3'),
        adjust(lot, -7),
        adjust(lot, +2),
      ]),
      ...sales.map(pick),
      api.orders.transitionStatus(w.tenantId, sales[1], OrderStatus.CANCELLED, w.manager.sub),
      receive(w, 5, { lotNumber: 'A' }),
    ]);
    // A loser is refused by a rule, never by a deadlock or a CHECK of the database.
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toBeInstanceOf(AppException);
    }
    expect(await assertLedger(w)).toBeGreaterThanOrEqual(10);
  }, 60000);

  it('two workers moving the same goods towards each other do not block each other', async () => {
    const w = await world();
    const ends = [await receive(w, 40, {}), await receive(w, 40, {}, w.cells['A-2'])];
    const results = await Promise.allSettled(
      Array.from({ length: 24 }, (_, i) =>
        api.inventory.move(w.tenantId, w.manager.sub, {
          inventoryItemId: ends[i % 2],
          warehouseId: w.warehouseId,
          type: MovementType.TRANSFER,
          quantity: 1,
          toCellId: w.cells[i % 2 ? 'A-1' : 'A-2'],
        }),
      ),
    );
    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    expect(await assertLedger(w)).toBe(80);
  }, 60000);

  it('a worker starting one pick and a colleague finishing another of the same order do not block each other', async () => {
    const w = await world();
    for (const lotNumber of ['A', 'B']) await receive(w, 5, { lotNumber });
    const id = await order(w, OrderType.OUTBOUND, [10]);
    await confirm(w, id);
    const [mine, theirs] = await openTasks(w, 'PICK');
    await api.tasks.claimTask({ id: w.worker.sub, tenantId: w.tenantId, role: 'WORKER' }, mine.id);
    await take(w.manager, theirs.id);

    let finished: ReturnType<typeof push> | undefined;
    await ds.transaction(async (manager) => {
      const start = (at: string) =>
        manager.query(`UPDATE tasks SET status = 'IN_PROGRESS', started_at = ${at} WHERE id = $1`, [
          mine.id,
        ]);
      await start('now()');
      finished = push(w.manager, SyncOperationType.TASK_COMPLETE, { taskId: theirs.id });
      const waiting = `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      while (!(await ds.query(waiting)).length) await new Promise((r) => setTimeout(r, 20));
      // The terminal's own start time is written second: PostgreSQL re-checks the order and product keys here.
      await start(`now() - interval '1 minute'`);
    });
    expect(await finished).toMatchObject({ outcome: 'APPLIED' });
    expect(await assertLedger(w)).toBe(10);
  }, 30000);
});
