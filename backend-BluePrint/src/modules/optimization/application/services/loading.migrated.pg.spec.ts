import { randomUUID } from 'crypto';
import { resolve } from 'path';
import { DataSource } from 'typeorm';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import { SyncService } from '../../../sync/application/services/sync.service';
import { TasksService } from '../../../tasks/application/services/tasks.service';
import { Task } from '../../../tasks/domain/entities/task.entity';
import { LoadingService } from './loading.service';
import { VehiclesService } from './vehicles.service';

/** Vehicles and the LOAD task on the MIGRATED schema. Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings, a *_test database. */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;
const VAN = {
  name: 'Газель',
  plate: 'а 123 вс 77',
  length: 420,
  width: 210,
  height: 210,
  maxPayloadKg: 1500,
};

describePg('loading (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  let vehicles: VehiclesService;
  let loading: LoadingService;
  let sync: SyncService;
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
      entities: [resolve(__dirname, '../../../../**/*.entity.ts')],
    });
    await ds.initialize();
    vehicles = new VehiclesService(ds);
    const repo = { save: (task: Task) => ds.getRepository(Task).save(task) };
    const tasks = Object.assign(Object.create(TasksService.prototype), {
      taskRepository: repo,
      scope: new CommandScopeService(ds),
      eventBus: { publish: jest.fn() },
      logger: { log: jest.fn() },
    }) as TasksService;
    loading = new LoadingService(ds, vehicles, tasks);
    sync = new SyncService(ds, {} as never, tasks);
  }, 30000);

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    for (const id of tenants) {
      for (const table of ['tasks', 'order_items', 'orders', 'products', 'users']) {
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
      box: randomUUID(),
      first: randomUUID(),
      last: randomUUID(),
    };
    tenants.push(w.tenantId);
    await ds.query(`INSERT INTO tenants (id, name, slug) VALUES ($1,'Load',$2)`, [
      w.tenantId,
      `load-${w.tenantId}`,
    ]);
    await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'W','W')`, [
      w.warehouseId,
      w.tenantId,
    ]);
    await ds.query(
      `INSERT INTO products (id, tenant_id, sku, name, weight, attributes) VALUES ($1,$2,'BOX','Коробка',10,$3)`,
      [w.box, w.tenantId, { dimensions: { length: 60, width: 40, height: 40 } }],
    );
    for (const [id, number] of [
      [w.first, 'SO-1'],
      [w.last, 'SO-2'],
    ]) {
      await ds.query(
        `INSERT INTO orders (id, tenant_id, warehouse_id, order_number, type, status) VALUES ($1,$2,$3,$4,'OUTBOUND','PACKED')`,
        [id, w.tenantId, w.warehouseId, number],
      );
      await ds.query(
        `INSERT INTO order_items (tenant_id, order_id, product_id, requested_quantity) VALUES ($1,$2,$3,6)`,
        [w.tenantId, id, w.box],
      );
    }
    return w;
  }

  it('keeps the vehicle catalogue per tenant and refuses a second vehicle with the same plate', async () => {
    const w = await world();
    const other = await world();
    const van = await vehicles.save(w.tenantId, VAN);
    expect(van).toMatchObject({ plate: 'А123ВС77', length: 420, maxPayloadKg: 1500, axles: null });
    await expect(vehicles.save(w.tenantId, { ...VAN, plate: 'А123ВС77' })).rejects.toMatchObject({
      status: 409,
    });
    expect(await vehicles.list(other.tenantId)).toEqual([]);
    await expect(vehicles.save(other.tenantId, VAN, van.id)).rejects.toMatchObject({ status: 404 });
    await expect(vehicles.archive(other.tenantId, van.id)).rejects.toMatchObject({ status: 404 });
    expect(await vehicles.save(w.tenantId, { ...VAN, length: 400 }, van.id)).toMatchObject({
      id: van.id,
      length: 400,
    });
    await vehicles.archive(w.tenantId, van.id);
    expect(await vehicles.list(w.tenantId)).toEqual([]);
    await vehicles.save(w.tenantId, VAN); // the plate is free again
  });

  it('gives the worker a LOAD task with the last delivery first, once per order', async () => {
    const w = await world();
    const van = await vehicles.save(w.tenantId, VAN);
    const orders = [
      { orderId: w.first, stop: 1 },
      { orderId: w.last, stop: 2 },
    ];
    const dry = await loading.createTask(w.tenantId, w.warehouseId, {
      vehicleId: van.id,
      orders,
      dryRun: true,
    });
    expect(dry).toMatchObject({ taskId: null, unplaced: [] });
    expect(dry.scheme.steps.map((s) => s.order)).toEqual([
      ...Array(6).fill('SO-2'),
      ...Array(6).fill('SO-1'),
    ]);
    // 12 boxes stand at the front wall, so the balance warning needs a decision.
    expect(dry.scheme.warnings.join()).toContain('к передней стенке');
    await expect(
      loading.createTask(w.tenantId, w.warehouseId, { vehicleId: van.id, orders }),
    ).rejects.toMatchObject({ status: 422 });

    const both = await Promise.allSettled(
      [1, 2].map(() =>
        loading.createTask(w.tenantId, w.warehouseId, {
          vehicleId: van.id,
          orders,
          acceptWarnings: true,
        }),
      ),
    );
    const [made, ...more] = both.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
    expect(more).toEqual([]);
    const [task] = await ds.query(
      `SELECT type, status, quantity, metadata FROM tasks WHERE id = $1`,
      [made.taskId],
    );
    expect(task).toMatchObject({ type: 'LOAD', status: 'PENDING', quantity: 12 });
    expect(task.metadata.loadingPlan.steps).toHaveLength(12);
    await expect(
      loading.createTask(w.tenantId, w.warehouseId, {
        vehicleId: van.id,
        orders: [orders[0]],
        acceptWarnings: true,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('brings the scheme to the terminal while the task is open', async () => {
    const w = await world();
    const van = await vehicles.save(w.tenantId, VAN);
    const { taskId } = await loading.createTask(w.tenantId, w.warehouseId, {
      vehicleId: van.id,
      orders: [{ orderId: w.first, stop: 1 }],
      acceptWarnings: true,
    });
    const userId = randomUUID();
    await ds.query(
      `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role) VALUES ($1,$2,$3,'x','И','И','WORKER')`,
      [userId, w.tenantId, `${userId}@test.local`],
    );
    const pull = async (status: string) => {
      await ds.query(`UPDATE tasks SET assigned_to = $2, status = $3 WHERE id = $1`, [
        taskId,
        userId,
        status,
      ]);
      const page = await sync.pull({ sub: userId, tenantId: w.tenantId, role: 'WORKER' } as never, {
        since: '2020-01-01T00:00:00Z',
        until: '2100-01-01T00:00:00Z',
      });
      return (page.tasks as Array<{ metadata: Record<string, { steps: unknown[] }> }>)[0].metadata;
    };
    expect((await pull('ASSIGNED')).loadingPlan.steps).toHaveLength(6);
    const closed = await pull('COMPLETED');
    expect(closed.loadingPlan).toBeUndefined();
    expect(closed.orderIds).toEqual([w.first]);
  });

  it('stacks no more than the product card allows', async () => {
    const w = await world();
    const van = await vehicles.save(w.tenantId, { ...VAN, length: 60, width: 60, height: 210 });
    const dry = async () =>
      (
        await loading.createTask(w.tenantId, w.warehouseId, {
          vehicleId: van.id,
          orders: [{ orderId: w.first, stop: 1 }],
          dryRun: true,
        })
      ).scheme.steps.length;
    expect(await dry()).toBe(5);
    await ds.query(
      `UPDATE products SET attributes = attributes || '{"maxLoadAboveKg": 10}' WHERE id = $1`,
      [w.box],
    );
    expect(await dry()).toBe(2);
  });

  it('refuses foreign, closed and unmeasured cargo, and cargo that does not fit', async () => {
    const w = await world();
    const other = await world();
    const van = await vehicles.save(w.tenantId, { ...VAN, length: 60, width: 60, height: 60 });
    const plan = (orderId: string, over = {}) =>
      loading.createTask(w.tenantId, w.warehouseId, {
        vehicleId: van.id,
        orders: [{ orderId, stop: 1 }],
        ...over,
      });

    await expect(plan(other.first)).rejects.toMatchObject({ status: 422 });
    expect((await plan(w.first, { dryRun: true })).unplaced).toHaveLength(5);
    await expect(plan(w.first, { acceptWarnings: true })).rejects.toThrow('Не помещается мест: 5');
    await ds.query(`UPDATE orders SET status = 'SHIPPED' WHERE id = $1`, [w.last]);
    await expect(plan(w.last)).rejects.toThrow('Нельзя погрузить: SO-2');
    await ds.query(`UPDATE products SET attributes = '{}' WHERE id = $1`, [w.box]);
    await expect(plan(w.first)).rejects.toMatchObject({
      details: { products: [{ productId: w.box, sku: 'BOX', name: 'Коробка', weight: 10 }] },
    });
  });
});
