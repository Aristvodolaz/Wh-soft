import { INestApplication } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { syntheticCargo } from '../src/modules/optimization/domain/loading/synthetic-cargo';
import { runAsSystem } from '../src/shared/database/tenant-context';
import { createE2eApp } from './create-e2e-app';

/**
 * Loading over HTTP on a migrated database: vehicle, orders, route, scheme, task, terminal, shipment.
 * SQL only prepares the organisation with its goods and reads the result.
 */
describe('Vehicle loading (e2e)', () => {
  let app: INestApplication;
  let ds: DataSource;
  const tag = randomUUID().slice(0, 8);
  const slug = `synthetic-loading-${tag}`;
  const password = `Synthetic-${tag}-Passw0rd!`;
  const tenantId = randomUUID();
  const warehouseId = randomUUID();
  const workerId = randomUUID();
  const token: Record<string, string> = {};
  type Step = { n: number; on: number | null; order: string; sku: string };
  const query = (sql: string, params: unknown[]) => runAsSystem(() => ds.query(sql, params));
  const send = (method: 'get' | 'post', path: string, who: string, body?: object) =>
    request(app.getHttpServer())
      [method](`/api/v1/${path}`)
      .set('Authorization', `Bearer ${token[who]}`)
      .set('X-Forwarded-For', `2001:db8::${tag.slice(0, 4)}:${tag.slice(4)}`)
      .send(body);
  async function ok(method: 'get' | 'post', path: string, who: string, body?: object) {
    const res = await send(method, path, who, body);
    if (res.status >= 300) throw new Error(`${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.data;
  }
  const push = async (...operations: Array<[type: string, payload: object]>) =>
    (
      await ok('post', 'sync/push', 'WORKER', {
        deviceId: 'tsd',
        operations: operations.map(([type, payload]) => ({
          opId: randomUUID(),
          type,
          occurredAt: new Date().toISOString(),
          payload,
        })),
      })
    ).results.map((r: { outcome: string }) => r.outcome);

  /** A product with its size on the card and units on the shelf. */
  async function product(
    sku: string,
    weight: number,
    [length, width, height]: number[],
    more = {},
  ): Promise<string> {
    const id = randomUUID();
    await query(
      `INSERT INTO products (id, tenant_id, sku, name, weight, attributes) VALUES ($1,$2,$3,$3,$4,$5)`,
      [id, tenantId, sku, weight, { dimensions: { length, width, height }, ...more }],
    );
    await query(
      `INSERT INTO inventory_items (tenant_id, warehouse_id, product_id, cell_id, quantity)
       SELECT $1, $2, $3, id, 100 FROM cells WHERE tenant_id = $1`,
      [tenantId, warehouseId, id],
    );
    return id;
  }
  /** Created, confirmed and picked the way the web does it. */
  async function pickedOrder(orderNumber: string, lines: Array<[id: string, count: number]>) {
    const { id } = await ok('post', 'orders', 'MANAGER', {
      warehouseId,
      type: 'OUTBOUND',
      orderNumber,
      items: lines.map(([productId, requestedQuantity]) => ({ productId, requestedQuantity })),
    });
    await ok('post', `orders/${id}/confirm`, 'MANAGER');
    const tasks = await query(`SELECT id FROM tasks WHERE order_id = $1 AND type = 'PICK'`, [id]);
    for (const task of tasks) {
      await ok('post', `tasks/${task.id}/claim`, 'WORKER');
      const steps = await push(
        ['TASK_START', { taskId: task.id }],
        ['TASK_COMPLETE', { taskId: task.id }],
      );
      expect(steps).toEqual(['APPLIED', 'APPLIED']);
    }
    return id as string;
  }
  const vehicle = async (name: string, maxPayloadKg: number, length = 400) =>
    (
      await ok('post', 'optimization/vehicles', 'MANAGER', {
        name,
        length,
        width: 210,
        height: 205,
        maxPayloadKg,
      })
    ).id as string;
  const path = `optimization/warehouses/${warehouseId}/loading/tasks`;
  const loadTasks = async () =>
    (await query(`SELECT id FROM tasks WHERE tenant_id = $1 AND type = 'LOAD'`, [tenantId])).length;

  beforeAll(async () => {
    app = await createE2eApp();
    await app.listen(0, '127.0.0.1');
    ds = app.get(DataSource);
    await query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Synthetic loading', $2)`, [
      tenantId,
      slug,
    ]);
    await query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'W','W')`, [
      warehouseId,
      tenantId,
    ]);
    const [zone] = await query(
      `INSERT INTO zones (tenant_id, warehouse_id, name, code, type) VALUES ($1,$2,'S','S','STORAGE') RETURNING id`,
      [tenantId, warehouseId],
    );
    await query(
      `INSERT INTO cells (tenant_id, warehouse_id, zone_id, code, barcode) VALUES ($1,$2,$3,'A-1',$4)`,
      [tenantId, warehouseId, zone.id, `C-${tag}`],
    );
    const hash = await bcrypt.hash(password, 12);
    for (const [role, id] of [
      ['MANAGER', randomUUID()],
      ['WORKER', workerId],
    ]) {
      await query(
        `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active)
         VALUES ($1,$2,$3,$4,'Synthetic','User',$5,true)`,
        [id, tenantId, `${role}-${tag}@example.invalid`.toLowerCase(), hash, role],
      );
      await query(
        `INSERT INTO employee_warehouses (tenant_id, user_id, warehouse_id) VALUES ($1,$2,$3)`,
        [tenantId, id, warehouseId],
      );
      const session = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', `2001:db8::${tag.slice(0, 4)}:${tag.slice(4)}`)
        .send({ email: `${role}-${tag}@example.invalid`.toLowerCase(), password, tenantSlug: slug })
        .expect((res) => expect(res.status).toBeLessThan(300));
      token[role] = session.body.data.accessToken;
    }
  }, 60_000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      for (const table of [
        'order_shipments',
        'order_picks',
        'order_reservations',
        'inventory_movements',
        'task_events',
        'task_effects',
        'tasks',
        'order_items',
        'orders',
        'inventory_items',
        'products',
      ]) {
        await query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
      }
      await query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    }
    await app?.close();
  });

  it('the card the CSV import creates keeps the goods upright in the vehicle', async () => {
    // The body is what web-BluePrint importSchema makes of a row; the vehicle is 205 cm high.
    const create = (sku: string, more: object) =>
      ok('post', 'inventory/products', 'MANAGER', {
        sku,
        name: sku,
        unit: 'PIECE',
        weight: 10,
        attributes: { dimensions: { length: 40, width: 40, height: 208 }, ...more },
      });
    const plan = async (productId: string) => {
      const { id } = await ok('post', 'orders', 'MANAGER', {
        warehouseId,
        type: 'OUTBOUND',
        items: [{ productId, requestedQuantity: 1 }],
      });
      await query(`UPDATE orders SET status = 'PACKED' WHERE id = $1`, [id]);
      return ok('post', path, 'MANAGER', {
        vehicleId,
        orders: [{ orderId: id, stop: 1 }],
        dryRun: true,
      });
    };
    const vehicleId = await vehicle('Импорт', 1500);
    expect((await plan((await create('LIES', {})).id)).unplaced).toEqual([]);
    expect((await plan((await create('STANDS', { thisSideUp: true })).id)).unplaced).toHaveLength(
      1,
    );
  });

  it('goes from the catalogue to the shipment, once, whatever is repeated', async () => {
    const box = await product('BOX', 20, [60, 40, 40]);
    const lamp = await product('LAMP', 5, [40, 40, 40], { fragile: true });
    const near = await pickedOrder('SO-NEAR', [[box, 20]]);
    const far = await pickedOrder('SO-FAR', [
      [box, 15],
      [lamp, 4],
    ]);
    const vehicleId = await vehicle('Газель', 1500);
    const orders = [
      { orderId: near, stop: 1 },
      { orderId: far, stop: 2 },
    ];

    expect((await send('post', path, 'WORKER', { vehicleId, orders })).status).toBe(403);
    // Not picked yet: a preview is fine, a task would list boxes that may never be picked.
    const { id: later } = await ok('post', 'orders', 'MANAGER', {
      warehouseId,
      type: 'OUTBOUND',
      orderNumber: 'SO-EARLY',
      items: [{ productId: box, requestedQuantity: 20 }],
    });
    await ok('post', `orders/${later}/confirm`, 'MANAGER');
    const ahead = { vehicleId, orders: [{ orderId: later, stop: 1 }], acceptWarnings: true };
    expect((await send('post', path, 'MANAGER', { ...ahead, dryRun: true })).status).toBe(200);
    const refused = await send('post', path, 'MANAGER', ahead);
    expect(refused.status).toBe(422);
    expect(refused.body.message).toContain('Сначала закончите отбор: SO-EARLY');
    const dry = await ok('post', path, 'MANAGER', { vehicleId, orders, dryRun: true });
    expect(dry).toMatchObject({ taskId: null, blockers: [], unplaced: [] });
    expect(dry.scheme.steps).toHaveLength(39);
    expect(dry.scheme.steps.slice(0, 19).every((s: Step) => s.order === 'SO-FAR')).toBe(true);
    const lamps = dry.scheme.steps.filter((s: Step) => s.sku === 'LAMP').map((s: Step) => s.n);
    expect(dry.scheme.steps.filter((s: Step) => lamps.includes(s.on))).toEqual([]);

    const confirm = () =>
      send('post', path, 'MANAGER', {
        vehicleId,
        orders,
        acceptWarnings: true,
        assignedTo: workerId,
      });
    const answers = await Promise.all([confirm(), confirm(), confirm(), confirm(), confirm()]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409, 409, 409, 409]);
    expect((await confirm()).status).toBe(409);
    expect(await loadTasks()).toBe(1);
    const taskId = answers.find((r) => r.status === 200)!.body.data.taskId;

    // The terminal gets the scheme the manager has seen.
    const pulled = (await ok('get', 'sync/pull', 'WORKER')).tasks.find(
      (t: { id: string }) => t.id === taskId,
    );
    expect(pulled.metadata.loadingPlan.steps).toEqual(dry.scheme.steps);

    // The goods are being loaded: they neither leave nor are cancelled.
    const ship = { commandId: randomUUID() };
    const early = await send('post', `orders/${near}/ship`, 'MANAGER', ship);
    expect(early.status).toBe(409);
    expect(early.body.message).toContain('Заказ ещё грузят');
    expect((await send('post', `orders/${near}/cancel`, 'MANAGER')).status).toBe(409);

    const finish = (quantity?: number): [string, object] => ['TASK_COMPLETE', { taskId, quantity }];
    expect(await push(['TASK_START', { taskId }], finish(38))).toEqual(['APPLIED', 'REJECTED']);
    // A terminal that could not read the scheme sends no count, and neither does the web page.
    expect(await push(finish())).toEqual(['REJECTED']);
    const web = await send('post', `tasks/${taskId}/complete`, 'MANAGER');
    expect(web.status).toBe(422);
    expect(web.body.message).toContain('рассчитайте погрузку заново');
    expect(await push(finish(39))).toEqual(['APPLIED']);

    expect(await ok('post', `orders/${near}/ship`, 'MANAGER', ship)).toMatchObject({
      deducted: 20,
      status: 'SHIPPED',
    });
    expect(await ok('post', `orders/${near}/ship`, 'MANAGER', ship)).toMatchObject({ deducted: 0 });
    expect(await confirm().then((r) => r.status)).toBe(422); // one of the orders has left
  }, 60_000);

  it('refuses an overload over HTTP with the reason and the ways out', async () => {
    const press = await product('PRESS', 700, [80, 80, 80]);
    const heavy = await pickedOrder('SO-HEAVY', [[press, 3]]);
    const vehicleId = await vehicle('Малая', 1500);
    await vehicle('Большая', 5000, 750);
    const before = await loadTasks();
    const res = await send('post', path, 'MANAGER', {
      vehicleId,
      orders: [{ orderId: heavy, stop: 1 }],
      acceptWarnings: true,
    });
    expect(res.status).toBe(422);
    expect(res.body.message).toContain('Перегруз: груз весит 2100 кг, машина берёт 1500 кг');
    expect(res.body.details.alternatives.vehicles).toMatchObject([{ name: 'Большая' }]);
    // The same scheme cannot be brought in through the general task form either.
    const forged = await send('post', 'tasks', 'MANAGER', {
      warehouseId,
      type: 'LOAD',
      title: 'Погрузка',
      metadata: { loadingPlan: { steps: [] } },
    });
    expect(forged.status).toBe(422);
    // Nor a move that the slotting reports would count and, with a text instead of a number, fail on.
    const move = { warehouseId, type: 'TRANSFER', title: 'Перемещение' };
    for (const metadata of [{ source: 'dynamic-slotting' }, { savedTravelM: 'abc' }]) {
      expect((await send('post', 'tasks', 'MANAGER', { ...move, metadata })).status).toBe(422);
    }
    // A value that the database cannot store is the sender's mistake, not a failure of the server.
    for (const url of [
      `orders?warehouseId=${warehouseId}&status=x`,
      'inventory/products?search=%00',
      `analytics/employees/${workerId}/kpi?from=1&to=9`,
      `analytics/employees/${workerId}/kpi?from=2026-02-30`,
    ]) {
      const res = await send('get', url, 'MANAGER');
      expect([url, res.status]).toEqual([url, 422]);
    }
    expect((await send('post', 'orders', 'MANAGER', [])).status).toBe(400);
    expect(await loadTasks()).toBe(before);
  }, 60_000);

  it.each([10, 50, 100])(
    'answers for %i products within 5 seconds',
    async (skus) => {
      const vehicleId = await vehicle(`Для ${skus}`, 3000);
      const orders = await Promise.all(
        [1, 2, 3, 4, 5].map(async (stop) => {
          const [{ id }] = await query(
            `INSERT INTO orders (tenant_id, warehouse_id, order_number, type, status)
           VALUES ($1,$2,$3,'OUTBOUND','PACKED') RETURNING id`,
            [tenantId, warehouseId, `T-${skus}-${stop}`],
          );
          return { orderId: id as string, stop };
        }),
      );
      for (const item of syntheticCargo(skus, 101)) {
        const id = await product(`${skus}-${item.id}`, item.weightKg, [item.l, item.w, item.h], {
          fragile: item.fragile,
        });
        await query(
          `INSERT INTO order_items (tenant_id, order_id, product_id, requested_quantity) VALUES ($1,$2,$3,1)`,
          [tenantId, orders[item.stop - 1].orderId, id],
        );
      }
      const full: number[] = [];
      const algorithm: number[] = [];
      for (let i = 0; i < 10; i++) {
        const from = performance.now();
        const res = await ok('post', path, 'MANAGER', {
          vehicleId,
          orders,
          dryRun: true,
        });
        full.push(performance.now() - from);
        algorithm.push(res.computeMs);
        expect(res).toMatchObject({ unplaced: [], blockers: [] });
        expect(res.scheme.steps).toHaveLength(skus);
      }
      const stat = (v: number[]) =>
        `${Math.round(v.reduce((a, b) => a + b, 0) / v.length)}/${Math.round(Math.max(...v))}`;
      process.stdout.write(
        `loading ${skus} SKU, ms mean/max: algorithm ${stat(algorithm)}, API ${stat(full)}\n`,
      );
      expect(Math.max(...full)).toBeLessThan(5000);
    },
    60_000,
  );
});
