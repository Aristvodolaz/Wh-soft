import { INestApplication, ValidationPipe } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { resolve } from 'path';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { AnalyticsService } from '../../modules/analytics/application/services/analytics.service';
import { EmployeesService } from '../../modules/employees/application/employees.service';
import { EmployeesController } from '../../modules/employees/interface/employees.controller';
import { InventoryService } from '../../modules/inventory/application/services/inventory.service';
import { MicroAnalysisService } from '../../modules/organization/application/micro-analysis.service';
import { MicroStockService } from '../../modules/organization/application/micro-stock.service';
import { MicroZonesService } from '../../modules/organization/application/micro-zones.service';
import { SYSTEM_DEFAULT_CODE } from '../../modules/organization/domain/system-storage';
import { MicroController } from '../../modules/organization/interface/micro.controller';
import { SyncService } from '../../modules/sync/application/services/sync.service';
import { SyncController } from '../../modules/sync/interface/controllers/sync.controller';
import { TasksService } from '../../modules/tasks/application/services/tasks.service';
import { Task } from '../../modules/tasks/domain/entities/task.entity';
import { TaskRepository } from '../../modules/tasks/infrastructure/repositories/task.repository';
import { TasksController } from '../../modules/tasks/interface/controllers/tasks.controller';
import { CellMapService } from '../../modules/warehouse/application/services/cell-map.service';
import { WarehouseService } from '../../modules/warehouse/application/services/warehouse.service';
import { WarehouseController } from '../../modules/warehouse/interface/controllers/warehouse.controller';
import { JwtPayload } from '../decorators/current-user.decorator';
import { CommandScopeService } from '../tenant/command-scope.service';
import { UserAccessPolicyGuard } from './user-access-policy.guard';

/**
 * A user with a warehouse allowlist on the MIGRATED schema: the terminal keeps working, other warehouses stay closed.
 * Gate: RUN_STOCK_PG=1, ORDERS_PG_* set, database name ending in _test.
 */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('warehouse scope (PostgreSQL, HTTP)', () => {
  let ds: DataSource;
  let app: INestApplication;
  let current: JwtPayload;
  const t = {
    tenant: randomUUID(),
    user: randomUUID(),
    product: randomUUID(),
    a: randomUUID(),
    b: randomUUID(),
    orderA: randomUUID(),
    orderB: randomUUID(),
    taskA: randomUUID(),
    taskB: randomUUID(),
    admin: randomUUID(),
    zoneA: randomUUID(),
    zoneB: randomUUID(),
    cellA: randomUUID(),
    cellB: randomUUID(),
    inA: randomUUID(),
    inB: randomUUID(),
    free: randomUUID(),
  };
  const as = (read: string[] | null, role = 'WORKER', sub = t.user) => {
    current = {
      sub,
      email: 'x@example.invalid',
      tenantId: t.tenant,
      role,
      read_warehouses: read,
      can_write: true,
    };
  };
  const http = () => request(app.getHttpServer());
  const start = (taskId: string) => ({
    deviceId: 'tsd-1',
    operations: [
      {
        opId: randomUUID(),
        type: 'TASK_START',
        occurredAt: new Date().toISOString(),
        payload: { taskId },
      },
    ],
  });

  beforeAll(async () => {
    const database = process.env.ORDERS_PG_DATABASE ?? '';
    if (!database.endsWith('_test')) throw new Error('ORDERS_PG_DATABASE must end with _test.');
    ds = await new DataSource({
      type: 'postgres',
      host: process.env.ORDERS_PG_HOST,
      port: Number(process.env.ORDERS_PG_PORT),
      database,
      username: process.env.ORDERS_PG_USER,
      password: process.env.ORDERS_PG_PASSWORD,
      entities: [resolve(__dirname, '../../**/*.entity.ts')],
    }).initialize();
    await ds.query(`INSERT INTO tenants (id, name, slug) VALUES ($1,'PG scope',$2)`, [
      t.tenant,
      `pg-${t.tenant}`,
    ]);
    await ds.query(
      `INSERT INTO users (id, tenant_id, first_name, last_name, email, role) VALUES ($1,$2,'A','B',$3,'WORKER')`,
      [t.user, t.tenant, `${t.user}@example.invalid`],
    );
    await ds.query(`INSERT INTO products (id, tenant_id, sku, name) VALUES ($1,$2,'S1','Бумага')`, [
      t.product,
      t.tenant,
    ]);
    for (const [id, role, list] of [
      [t.admin, 'SUPER_ADMIN', null],
      [t.inA, 'WORKER', [t.a]],
      [t.inB, 'WORKER', [t.a, t.b]],
      [t.free, 'WORKER', null],
    ] as const) {
      await ds.query(
        `INSERT INTO users (id, tenant_id, first_name, last_name, email, role, read_warehouse_ids) VALUES ($1,$2,'A','B',$3,$4,$5)`,
        [id, t.tenant, `${id}@example.invalid`, role, list],
      );
    }
    for (const [wh, order, task, qty, zone, cell] of [
      [t.a, t.orderA, t.taskA, 35, t.zoneA, t.cellA],
      [t.b, t.orderB, t.taskB, 28, t.zoneB, t.cellB],
    ] as const) {
      await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,$3,$3)`, [
        wh,
        t.tenant,
        `W${qty}`,
      ]);
      await ds.query(
        `INSERT INTO zones (id, tenant_id, warehouse_id, name, code) VALUES ($1,$2,$3,'Z','Z')`,
        [zone, t.tenant, wh],
      );
      await ds.query(
        `INSERT INTO cells (id, tenant_id, warehouse_id, zone_id, code) VALUES ($1,$2,$3,$4,'01')`,
        [cell, t.tenant, wh, zone],
      );
      const item = randomUUID();
      await ds.query(
        `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity) VALUES ($1,$2,$3,$4,$5,$6)`,
        [item, t.tenant, wh, t.product, cell, qty],
      );
      await ds.query(
        `INSERT INTO inventory_movements (id, tenant_id, warehouse_id, product_id, inventory_item_id, type, status, quantity, performed_by)
         VALUES ($1,$2,$3,$4,$5,'OUTBOUND','COMPLETED',$6,$7)`,
        [randomUUID(), t.tenant, wh, t.product, item, qty, t.user],
      );
      await ds.query(
        `INSERT INTO orders (id, tenant_id, warehouse_id, order_number, type, status) VALUES ($1,$2,$3,$4,'OUTBOUND','DRAFT')`,
        [order, t.tenant, wh, `O${qty}`],
      );
      await ds.query(
        `INSERT INTO tasks (id, tenant_id, warehouse_id, type, status, priority, title, assigned_to, assigned_at)
         VALUES ($1,$2,$3,'COUNT','ASSIGNED','NORMAL','T',$4, now())`,
        [task, t.tenant, wh, t.user],
      );
    }

    const tasks = new TasksService(
      new TaskRepository(ds.getRepository(Task)),
      { findById: async (id: string) => ({ id, isActive: true }) } as never,
      { publish: jest.fn() } as never,
      new CommandScopeService(ds),
      ds,
    );
    const org = {
      assertCapability: async () => undefined,
      provisionDefaultStorage: async () => ({ warehouseId: t.a, cellId: t.cellA }),
    } as never;
    const inventory = new InventoryService(
      {} as never,
      {} as never,
      {} as never,
      ds,
      { publish: jest.fn() } as never,
      new CommandScopeService(ds),
    );
    const warehouses = {
      existsByCode: async () => false,
      save: async (w: object) => ({ id: randomUUID(), ...w }),
    };
    const module = await Test.createTestingModule({
      controllers: [
        TasksController,
        SyncController,
        MicroController,
        EmployeesController,
        WarehouseController,
      ],
      providers: [
        { provide: DataSource, useValue: ds },
        { provide: TasksService, useValue: tasks },
        { provide: SyncService, useValue: new SyncService(ds, {} as never, tasks) },
        { provide: MicroStockService, useValue: new MicroStockService(ds, org, inventory) },
        { provide: MicroZonesService, useValue: new MicroZonesService(ds, org) },
        { provide: MicroAnalysisService, useValue: {} },
        { provide: EmployeesService, useValue: new EmployeesService(ds) },
        {
          provide: WarehouseService,
          useValue: new WarehouseService(warehouses as never, {} as never, {} as never),
        },
        { provide: CellMapService, useValue: {} },
        { provide: APP_GUARD, useClass: UserAccessPolicyGuard },
      ],
    })
      .overrideGuard(AuthGuard('jwt'))
      .useValue({ canActivate: () => true })
      .compile();
    app = module.createNestApplication();
    app.use((req: { user?: JwtPayload }, _res: unknown, next: () => void) => {
      req.user = current;
      next();
    });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
  }, 60000);

  afterAll(async () => {
    await app?.close();
    if (!ds?.isInitialized) return;
    const [ledger] = await ds.query(
      `SELECT table_name FROM information_schema.columns WHERE column_name = 'op_id' AND table_schema = 'public' LIMIT 1`,
    );
    for (const table of [
      ledger?.table_name,
      'admin_actions',
      'tasks',
      'orders',
      'inventory_movements',
      'inventory_items',
      'cells',
      'zones',
      'products',
      'warehouses',
      'users',
    ]) {
      if (table) await ds.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [t.tenant]);
    }
    await ds.query(`DELETE FROM tenants WHERE id = $1`, [t.tenant]);
    await ds.destroy();
  });

  it('terminal lists show only allowed warehouses and everything without a restriction', async () => {
    const ids = async (url: string, pick: (body: any) => { id: string }[]) => {
      const res = await http().get(url).expect(200);
      return pick(res.body)
        .map((row) => row.id)
        .sort();
    };
    for (const [read, expected] of [
      [[t.a], [t.taskA]],
      [null, [t.taskA, t.taskB].sort()],
    ] as const) {
      as(read as string[] | null);
      expect(await ids('/tasks/my', (b) => b.items)).toEqual(expected);
      expect(await ids('/sync/pull', (b) => b.tasks)).toEqual(expected);
      as(read as string[] | null, 'MANAGER');
      expect(await ids('/tasks', (b) => b.items)).toEqual(expected);
    }
    as([t.a]);
    await http().get(`/sync/pull?warehouseId=${t.b}`).expect(403);
    await http().get(`/sync/pull?warehouseId=${t.a}`).expect(200);
  });

  it('terminal actions work in an allowed warehouse and are refused in a closed one', async () => {
    as([t.a]);
    await http().get(`/tasks/${t.taskA}`).expect(200);
    await http().get(`/tasks/${t.taskB}`).expect(403);
    await http().post(`/tasks/${t.taskB}/start`).expect(403);
    await http().post(`/tasks/auto-assign?warehouseId=${t.b}`).expect(403);
    const push = async (id: string) =>
      (await http().post('/sync/push').send(start(id))).body.results[0].outcome;
    expect(await push(t.taskB)).toBe('REJECTED');
    expect(await push(t.taskA)).toBe('APPLIED');
  });

  it('resolves an order to its warehouse on the real schema', async () => {
    const guard = new UserAccessPolicyGuard(undefined as never, ds);
    const outside = (ids: string[]) => (guard as any).anyOrderOutside(t.tenant, ids, [t.a]);
    expect(await outside([t.orderA])).toBe(false);
    expect(await outside([t.orderA, t.orderB])).toBe(true);
    expect(await outside([randomUUID()])).toBe(false);
  });

  it('organisation-wide reads count only allowed warehouses', async () => {
    const org = { assertCapability: async () => undefined } as never;
    const stock = new MicroStockService(ds, org, {} as never);
    const from = '2020-01-01T00:00:00Z';
    await ds.query(
      `UPDATE tasks SET status = 'COMPLETED', completed_at = now() WHERE id = ANY($1::uuid[])`,
      [[t.taskA, t.taskB]],
    );
    for (const [read, qty, moves] of [
      [[t.a], 35, 1],
      [null, 63, 2],
      [undefined, 63, 2],
    ] as const) {
      const allowed = read as string[] | null | undefined;
      expect((await stock.listProducts(t.tenant, {}, allowed)).items[0].quantity).toBe(qty);
      expect((await stock.getProduct(t.tenant, t.product, allowed)).quantity).toBe(qty);
      expect((await stock.history(t.tenant, {}, allowed)).items).toHaveLength(moves);
      expect((await stock.summary(t.tenant, allowed)).recent).toHaveLength(moves);
      const abc = JSON.stringify(await new MicroAnalysisService(ds, org).abcXyz(t.tenant, allowed));
      expect(abc).toContain(String(qty));
      const kpi = await new AnalyticsService(ds).getEmployeeKpi(
        t.tenant,
        t.user,
        from,
        undefined,
        allowed,
      );
      expect(kpi.tasksCompleted).toBe(moves);
    }
    expect((await new MicroZonesService(ds, org).list(t.tenant, [t.a])).items).toEqual([]);
  });

  const key = () => ({ idempotencyKey: randomUUID() });
  const code = () => `Z${randomUUID().slice(0, 8)}`.toUpperCase();
  const quantity = async (warehouse: string) => {
    const [row] = await ds.query(
      `SELECT COALESCE(SUM(quantity), 0)::int AS n FROM inventory_items WHERE tenant_id = $1 AND warehouse_id = $2`,
      [t.tenant, warehouse],
    );
    return row.n as number;
  };

  it('MICRO commands work in an allowed warehouse and are refused in a closed one', async () => {
    await ds.query(`UPDATE warehouses SET code = $2 WHERE id = $1`, [t.a, SYSTEM_DEFAULT_CODE]);
    const run = async (zoneId: string) => {
      const send = async (url: string, body: object) =>
        (await http().post(`/micro/${url}`).send(body)).status;
      return {
        create: await send('products', { ...key(), name: 'N', openingBalance: 1, zoneId }),
        receive: await send(`products/${t.product}/receive`, { ...key(), quantity: 2, zoneId }),
        issue: await send(`products/${t.product}/issue`, { ...key(), quantity: 1, zoneId }),
        racks: await send(`zones/${zoneId}/racks`, { racks: 1, levels: 1, cellsPerLevel: 1 }),
        zone: await send('zones', { name: 'N', code: code() }),
      };
    };
    const ok = { create: 201, receive: 200, issue: 200, racks: 201, zone: 201 };
    const denied = { create: 403, receive: 403, issue: 403, racks: 403, zone: 403 };
    const before = [await quantity(t.a), await quantity(t.b)];

    as([t.a], 'MANAGER', t.admin);
    expect(await run(t.zoneA)).toEqual(ok);
    // The zone belongs to a closed warehouse, only creating a zone in the default warehouse stays possible
    expect(await run(t.zoneB)).toEqual({ ...denied, zone: 201 });
    expect([await quantity(t.a), await quantity(t.b)]).toEqual([before[0] + 2, before[1]]);

    // The default warehouse itself is closed
    as([t.b], 'MANAGER', t.admin);
    expect(await run(t.zoneA)).toEqual(denied);
    await http()
      .post(`/micro/products/${t.product}/receive`)
      .send({ ...key(), quantity: 1 })
      .expect(403);
    await http()
      .post(`/micro/products/${t.product}/issue`)
      .send({ ...key(), quantity: 1 })
      .expect(403);
    await http()
      .post('/micro/products')
      .send({ ...key(), name: 'N', openingBalance: 1 })
      .expect(403);
    // Without an opening balance the product is a catalogue entry
    await http()
      .post('/micro/products')
      .send({ ...key(), name: 'N', openingBalance: 0 })
      .expect(201);
    expect(await quantity(t.a)).toBe(before[0] + 2);

    as([t.a]);
    const received = await http()
      .post(`/micro/products/${t.product}/receive`)
      .send({ ...key(), quantity: 1 })
      .expect(200);
    expect(received.body.product.quantity).toBe(35 + 1 + 1); // no stock of the closed warehouse in the reply

    as(null, 'MANAGER', t.admin);
    expect(await run(t.zoneA)).toEqual(ok);
    const all = await http()
      .post(`/micro/products/${t.product}/receive`)
      .send({ ...key(), quantity: 1 })
      .expect(200);
    expect(all.body.product.quantity).toBe(35 + 1 + 1 + 1 + 1 + 28);
  });

  it('employees are managed only when their warehouse list is inside the list of the administrator', async () => {
    const run = async (id: string) => {
      const base = `/employees/${id}`;
      return [
        (await http().patch(`${base}/profile`).send({ firstName: 'C', lastName: 'D' })).status,
        (await http().post(`${base}/pin`).send({ pin: '4821' })).status,
        (await http().patch(`${base}/role`).send({ role: 'ANALYST' })).status,
        (await http().post(`${base}/deactivate`)).status,
      ];
    };
    const row = async (id: string) =>
      (
        await ds.query(
          `SELECT first_name, pin_hash, role, is_active, read_warehouse_ids FROM users WHERE id = $1`,
          [id],
        )
      )[0];
    const untouched = { first_name: 'A', pin_hash: null, role: 'WORKER', is_active: true };

    as([t.a], 'SUPER_ADMIN', t.admin);
    expect(await run(t.inA)).toEqual([200, 201, 200, 201]);
    expect(await row(t.inA)).toMatchObject({
      first_name: 'C',
      role: 'ANALYST',
      is_active: false,
      read_warehouse_ids: [t.a],
    });
    expect(await run(t.inB)).toEqual([403, 403, 403, 403]); // wider than the administrator's own list
    expect(await run(t.free)).toEqual([403, 403, 403, 403]); // no restriction at all
    expect(await row(t.inB)).toMatchObject(untouched);
    expect(await row(t.free)).toMatchObject(untouched);

    as(null, 'SUPER_ADMIN', t.admin);
    expect(await run(t.inB)).toEqual([200, 201, 200, 201]);
    expect(await run(t.free)).toEqual([200, 201, 200, 201]);
  });

  it('a new employee gets the warehouse list of the administrator who created it', async () => {
    const create = (warehouseId: string, role: string) =>
      http()
        .post('/employees')
        .send({
          email: `${randomUUID()}@example.invalid`,
          password: 'secret-pass',
          firstName: 'N',
          lastName: 'E',
          role,
          warehouseId,
        });
    const list = async (id: string) =>
      (await ds.query(`SELECT read_warehouse_ids FROM users WHERE id = $1`, [id]))[0]
        .read_warehouse_ids;

    as([t.a], 'SUPER_ADMIN', t.admin);
    for (const role of ['WORKER', 'SUPER_ADMIN']) {
      const created = await create(t.a, role).expect(201);
      expect(await list(created.body.id)).toEqual([t.a]);
    }
    await create(t.b, 'WORKER').expect(403);

    as(null, 'SUPER_ADMIN', t.admin);
    const free = await create(t.a, 'WORKER').expect(201);
    expect(await list(free.body.id)).toBeNull();
  });

  it('warehouse access is set within the list of the administrator and closes work elsewhere', async () => {
    const id = randomUUID();
    const task = randomUUID();
    await ds.query(
      `INSERT INTO users (id, tenant_id, first_name, last_name, email, role) VALUES ($1,$2,'A','B',$3,'WORKER')`,
      [id, t.tenant, `${id}@example.invalid`],
    );
    const set = (warehouseIds: unknown, user = id) =>
      http().put(`/employees/${user}/warehouse-access`).send({ warehouseIds });
    const list = async () =>
      (await ds.query(`SELECT read_warehouse_ids AS ids FROM users WHERE id = $1`, [id]))[0].ids;

    as([t.a], 'SUPER_ADMIN', t.admin);
    await set([t.a]).expect(403); // an employee without a restriction is outside a limited administrator's reach

    as(null, 'SUPER_ADMIN', t.admin);
    await set(undefined).expect(400);
    await set([]).expect(400);
    await set([randomUUID()]).expect(404);
    await set([t.a], t.admin).expect(403); // nobody changes their own access
    await http().put(`/employees/${id}/warehouses/${t.b}`).expect(204);
    await ds.query(
      `INSERT INTO tasks (id, tenant_id, warehouse_id, type, status, priority, title, assigned_to, assigned_at)
       VALUES ($1,$2,$3,'COUNT','ASSIGNED','NORMAL','T',$4, now())`,
      [task, t.tenant, t.b, id],
    );
    await set([t.a]).expect(409);
    expect(await list()).toBeNull();
    await ds.query(`UPDATE tasks SET status = 'CANCELLED' WHERE id = $1`, [task]);
    await set([t.a, t.a.toUpperCase()]).expect(204);
    expect(await list()).toEqual([t.a]);
    expect(
      await ds.query(`SELECT warehouse_id FROM employee_warehouses WHERE user_id = $1`, [id]),
    ).toEqual([]);
    await http().put(`/employees/${id}/warehouses/${t.b}`).expect(422); // no access, so no work there
    await http().put(`/employees/${id}/warehouses/${t.a}`).expect(204);

    as([t.a], 'SUPER_ADMIN', t.admin);
    await set([t.a, t.b]).expect(403);
    await set(null).expect(403);
    await set([t.a]).expect(204);

    as(null, 'SUPER_ADMIN', t.admin);
    await set(null).expect(204);
    expect(await list()).toBeNull();
    const audit = await ds.query(
      `SELECT detail FROM admin_actions WHERE target_id = $1 AND action = 'WAREHOUSE_ACCESS' ORDER BY created_at`,
      [id],
    );
    expect(audit[0].detail).toEqual({ from: null, to: [t.a] });
    expect(audit).toHaveLength(3);
  });

  it('the last administrator with every warehouse cannot be limited', async () => {
    const other = randomUUID();
    await ds.query(
      `INSERT INTO users (id, tenant_id, first_name, last_name, email, role) VALUES ($1,$2,'A','B',$3,'SUPER_ADMIN')`,
      [other, t.tenant, `${other}@example.invalid`],
    );
    // The state after the other half of a race: the actor's token is still unrestricted, its row is not.
    await ds.query(`UPDATE users SET read_warehouse_ids = $2 WHERE id = $1`, [t.admin, [t.a]]);
    as(null, 'SUPER_ADMIN', t.admin);
    const limit = () =>
      http()
        .put(`/employees/${other}/warehouse-access`)
        .send({ warehouseIds: [t.a] });
    await limit().expect(409);
    await ds.query(`UPDATE users SET read_warehouse_ids = NULL WHERE id = $1`, [t.admin]);
    await limit().expect(204);
  });

  it('a warehouse can be created with and without a restriction', async () => {
    for (const read of [[t.a], null]) {
      as(read, 'SUPER_ADMIN', t.admin);
      await http().post('/warehouses').send({ name: 'New', code: code() }).expect(201);
    }
  });
});
