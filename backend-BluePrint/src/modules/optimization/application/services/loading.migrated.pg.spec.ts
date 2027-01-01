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
    const unchecked = 'Нагрузка на оси не проверена';
    expect(dry.scheme.warnings.join()).toContain(unchecked);
    await expect(
      loading.createTask(w.tenantId, w.warehouseId, { vehicleId: van.id, orders }),
    ).rejects.toMatchObject({ status: 422, message: expect.stringContaining(unchecked) });
    const axles = { frontAxleX: -80, rearAxleX: 290, maxFrontAxleKg: 1750, maxRearAxleKg: 2600 };
    for (const [set, warned] of [
      [{ ...axles, tareKg: 2100, tareCogX: 40 }, false],
      [{ ...axles, maxRearAxleKg: undefined, tareKg: 2100, tareCogX: 40 }, true],
    ] as const) {
      const other = await vehicles.save(w.tenantId, { ...VAN, plate: `AX${warned}`, axles: set });
      const plan = { vehicleId: other.id, orders, dryRun: true };
      const { scheme } = await loading.createTask(w.tenantId, w.warehouseId, plan);
      expect(scheme.warnings.join().includes(unchecked)).toBe(warned);
    }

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

  /** The order gets one more line: `count` units of a new product. */
  async function addLine(
    w: Awaited<ReturnType<typeof world>>,
    orderId: string,
    count: number,
    weight: number,
    [length, width, height]: number[],
    attributes = {},
  ) {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO products (id, tenant_id, sku, name, weight, attributes) VALUES ($1,$2,$3,'Груз',$4,$5)`,
      [id, w.tenantId, id, weight, { dimensions: { length, width, height }, ...attributes }],
    );
    await ds.query(
      `INSERT INTO order_items (tenant_id, order_id, product_id, requested_quantity) VALUES ($1,$2,$3,$4)`,
      [w.tenantId, orderId, id, count],
    );
  }
  const loadTasks = async (tenantId: string): Promise<number> =>
    Number(
      (
        await ds.query(`SELECT count(*) FROM tasks WHERE tenant_id = $1 AND type = 'LOAD'`, [
          tenantId,
        ])
      )[0].count,
    );

  it('refuses an overload whatever is accepted, and names a vehicle and an order that solve it', async () => {
    const w = await world();
    const van = await vehicles.save(w.tenantId, VAN);
    const small = await vehicles.save(w.tenantId, {
      ...VAN,
      name: 'Малая',
      plate: '',
      maxPayloadKg: 500,
    });
    const truck = await vehicles.save(w.tenantId, {
      ...VAN,
      name: 'Фура',
      plate: '',
      length: 800,
      maxPayloadKg: 9000,
    });
    await addLine(w, w.last, 4, 400, [100, 100, 100]);
    const request = {
      vehicleId: van.id,
      orders: [
        { orderId: w.first, stop: 1 },
        { orderId: w.last, stop: 2 },
      ],
    };
    const dry = await loading.createTask(w.tenantId, w.warehouseId, { ...request, dryRun: true });
    expect(dry.blockers[0]).toBe('Перегруз: груз весит 1720 кг, машина берёт 1500 кг');
    expect(dry.alternatives).toEqual({
      vehicles: [{ id: truck.id, name: 'Фура', plate: null }],
      orders: [{ id: w.last, orderNumber: 'SO-2' }],
    });
    expect(dry.alternatives.vehicles.map((v) => v.id)).not.toContain(small.id);
    await expect(
      loading.createTask(w.tenantId, w.warehouseId, { ...request, acceptWarnings: true }),
    ).rejects.toMatchObject({
      status: 422,
      message: expect.stringContaining('Можно так: выберите другую машину: Фура'),
      details: { blockers: dry.blockers, alternatives: dry.alternatives },
    });
    expect(await loadTasks(w.tenantId)).toBe(0);
    // The way out that was named really works.
    await expect(
      loading.createTask(w.tenantId, w.warehouseId, {
        ...request,
        vehicleId: truck.id,
        acceptWarnings: true,
      }),
    ).resolves.toMatchObject({ blockers: [], taskId: expect.any(String) });
  });

  it('refuses a load whose centre of gravity is out of the safe limits', async () => {
    const w = await world();
    const van = await vehicles.save(w.tenantId, { ...VAN, length: 400, height: 205 });
    await ds.query(`DELETE FROM order_items WHERE tenant_id = $1`, [w.tenantId]);
    // The heavy goods leave last, so the light ones must stand between them and the doors.
    await addLine(w, w.last, 1, 1400, [95, 210, 100], { thisSideUp: true });
    await addLine(w, w.first, 6, 5, [100, 105, 200], { thisSideUp: true, fragile: true });
    const request = {
      vehicleId: van.id,
      orders: [
        { orderId: w.first, stop: 1 },
        { orderId: w.last, stop: 2 },
      ],
      acceptWarnings: true,
    };
    await expect(loading.createTask(w.tenantId, w.warehouseId, request)).rejects.toThrow(
      /Центр тяжести смещён на \d+ см к передней стенке.*уберите из рейса один из заказов: SO-1/,
    );
    expect(await loadTasks(w.tenantId)).toBe(0);
  });

  it('makes one task of ten simultaneous confirmations and of a later repeat', async () => {
    const w = await world();
    const van = await vehicles.save(w.tenantId, VAN);
    const confirm = () =>
      loading.createTask(w.tenantId, w.warehouseId, {
        vehicleId: van.id,
        orders: [
          { orderId: w.first, stop: 1 },
          { orderId: w.last, stop: 2 },
        ],
        acceptWarnings: true,
      });
    const all = await Promise.allSettled(Array.from({ length: 10 }, confirm));
    expect(all.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of all) if (r.status === 'rejected') expect(r.reason.status).toBe(409);
    await expect(confirm()).rejects.toMatchObject({ status: 409 });
    expect(await loadTasks(w.tenantId)).toBe(1);

    // Finished, but the goods have not left: loading them again is asked about, not done silently.
    await ds.query(
      `UPDATE tasks SET status = 'COMPLETED', completed_at = now() WHERE tenant_id = $1`,
      [w.tenantId],
    );
    await expect(
      loading.createTask(w.tenantId, w.warehouseId, {
        vehicleId: van.id,
        orders: [{ orderId: w.first, stop: 1 }],
      }),
    ).rejects.toThrow('Уже есть завершённая погрузка: SO-1');
  });

  it('waits for a shipment in progress and does not make a task for goods that have left', async () => {
    const w = await world();
    const van = await vehicles.save(w.tenantId, VAN);
    const shipping = ds.createQueryRunner();
    await shipping.connect();
    await shipping.startTransaction();
    await shipping.query(`UPDATE orders SET status = 'SHIPPED' WHERE id = $1`, [w.first]);
    const creating = loading.createTask(w.tenantId, w.warehouseId, {
      vehicleId: van.id,
      orders: [{ orderId: w.first, stop: 1 }],
      acceptWarnings: true,
    });
    const settled = expect(creating).rejects.toThrow('Нельзя погрузить: SO-1');
    await new Promise((done) => setTimeout(done, 500));
    await shipping.commitTransaction();
    await shipping.release();
    await settled;
    expect(await loadTasks(w.tenantId)).toBe(0);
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
