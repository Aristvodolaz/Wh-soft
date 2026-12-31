import { INestApplication } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import * as request from 'supertest';
import { DataSource, EntityManager } from 'typeorm';
import { runAsSystem } from '../src/shared/database/tenant-context';
import { createE2eApp } from './create-e2e-app';

/**
 * The whole warehouse cycle over HTTP, from a new organisation to the reports, on a migrated database.
 * Two organisations with the same codes, products and order numbers go through every step at the same time.
 * Terminal steps go through /sync/push, as on a real device. SQL is used only for the platform administrator
 * (there is no route that creates the first one) and to check the books.
 */
describe('Warehouse cycle (e2e)', () => {
  let app: INestApplication;
  let ds: DataSource;
  let platform: string;
  const tag = randomUUID().slice(0, 8);
  const password = `Synthetic-${tag}-Passw0rd!`;
  const address = `2001:db8::${tag.slice(0, 4)}:${tag.slice(4)}`;
  const platformTenant = randomUUID();
  const platformUser = randomUUID();
  const query = (sql: string, params: unknown[]) => runAsSystem(() => ds.query(sql, params));

  async function start() {
    app = await createE2eApp();
    // Listening: supertest would otherwise open and close the port around each of the parallel requests.
    await app.listen(0, '127.0.0.1');
    ds = app.get(DataSource);
  }

  interface Org {
    slug: string;
    tenantId: string;
    warehouseId: string;
    admin: string;
    manager: string;
    managerId: string;
    /** Two storekeepers with terminals. */
    workers: string[];
    workerIds: string[];
    cells: Record<string, string>;
    products: Record<string, string>;
    supply: string;
    sale: string;
    countId: string;
  }
  const orgs = ['a', 'b'].map((name) => ({ slug: `synthetic-cycle-${name}-${tag}` }) as Org);
  const both = (step: (org: Org) => Promise<void>) => async () => {
    await Promise.all(orgs.map(step));
  };

  let broken = '';
  /** The steps build on each other: after a failure the next ones say so instead of failing at random. */
  const step = (name: string, run: () => Promise<void>) =>
    it(
      name,
      async () => {
        if (broken) throw new Error(`An earlier step failed: ${broken}`);
        broken = name;
        await run();
        broken = '';
      },
      60_000,
    );

  type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';
  const send = (method: Method, path: string, token: string, body?: object) => {
    const call = request(app.getHttpServer())[method](`/api/v1/${path}`);
    if (token) void call.set('Authorization', `Bearer ${token}`);
    // An address of its own, so that sign-ins of earlier runs do not use up the limit of this one.
    void call.set('X-Forwarded-For', address);
    return call.send(body);
  };
  /** A call that must succeed; returns the data. */
  async function ok(method: Method, path: string, token: string, body?: object): Promise<any> {
    const res = await send(method, path, token, body);
    if (res.status >= 300) {
      throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    }
    return res.body.data;
  }
  const statuses = async (calls: Array<PromiseLike<request.Response>>) =>
    (await Promise.all(calls)).map((r) => r.status).sort();

  interface Operation {
    opId: string;
    type: string;
    occurredAt: string;
    payload: Record<string, unknown>;
  }
  const operation = (type: string, payload: Record<string, unknown>): Operation => ({
    opId: randomUUID(),
    type,
    occurredAt: new Date().toISOString(),
    payload,
  });
  async function push(token: string, ...operations: Operation[]): Promise<string[]> {
    const data = await ok('post', 'sync/push', token, { deviceId: 'tsd', operations });
    return data.results.map((r: { outcome: string }) => r.outcome);
  }
  /** What the terminal does with a free task: claim, start, finish with a scan. */
  async function scan(token: string, taskId: string, payload: object): Promise<string> {
    await ok('post', `tasks/${taskId}/claim`, token);
    const [started, done] = await push(
      token,
      operation('TASK_START', { taskId }),
      operation('TASK_COMPLETE', { taskId, ...payload }),
    );
    expect(started).toBe('APPLIED');
    return done;
  }
  const freeTasks = async (org: Org, type: string) =>
    (await ok('get', `tasks?warehouseId=${org.warehouseId}&type=${type}&status=PENDING`, org.admin))
      .items as Array<{
      id: string;
      quantity: number;
      productId: string;
      metadata: Record<string, string>;
    }>;
  const stock = async (org: Org) =>
    Object.fromEntries(
      (await ok('get', `inventory?warehouseId=${org.warehouseId}`, org.manager)).items
        .filter((i: { quantity: number }) => i.quantity > 0)
        .map((i: Record<string, unknown>) => [
          i.serialNumber ?? i.lotNumber ?? 'plain',
          [i.quantity, i.reservedQuantity],
        ]),
    );
  const order = async (org: Org, id: string) => ok('get', `orders/${id}`, org.manager);

  /** The connection drops at the first statement that matches, once, for this organisation only. */
  const drops = new Map<string, RegExp>();
  const dropConnection = (org: Org, pattern: RegExp) => drops.set(org.tenantId, pattern);
  function watchConnection() {
    const original = EntityManager.prototype.query;
    jest.spyOn(EntityManager.prototype, 'query').mockImplementation(function (
      this: EntityManager,
      text: string,
      params?: any,
    ) {
      const tenantId = [...drops.keys()].find((id) => params?.includes(id));
      if (tenantId && drops.get(tenantId)!.test(text)) {
        drops.delete(tenantId);
        return Promise.reject(new Error('connection lost'));
      }
      return original.call(this, text, params);
    } as typeof original);
  }

  /** Every unit on stock has its movement, and every reserve its order. */
  async function assertBooks(org: Org, total: number) {
    const [books] = await query(
      `SELECT (SELECT SUM(quantity)::int FROM inventory_items WHERE tenant_id = $1) AS stock,
              (SELECT SUM(CASE type WHEN 'INBOUND' THEN quantity WHEN 'OUTBOUND' THEN -quantity
                 WHEN 'ADJUSTMENT' THEN substring(notes from 'after=(\\d+)')::int - substring(notes from 'before=(\\d+)')::int
                 ELSE 0 END)::int FROM inventory_movements WHERE tenant_id = $1) AS moved,
              (SELECT SUM(reserved_quantity)::int FROM inventory_items WHERE tenant_id = $1) AS reserved,
              (SELECT COALESCE(SUM(quantity), 0)::int FROM order_reservations WHERE tenant_id = $1 AND NOT released) AS held`,
      [org.tenantId],
    );
    expect(books).toMatchObject({ stock: total, moved: total });
    expect(books.reserved).toBe(books.held);
  }

  beforeAll(async () => {
    watchConnection();
    await start();
    await query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Synthetic platform', $2)`, [
      platformTenant,
      `synthetic-cycle-p-${tag}`,
    ]);
    await query(
      `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active)
       VALUES ($1, $2, $3, $4, 'Synthetic', 'Platform', 'SUPER_ADMIN', true)`,
      [
        platformUser,
        platformTenant,
        `platform-${tag}@example.invalid`,
        await bcrypt.hash(password, 12),
      ],
    );
    await query(`INSERT INTO platform_admins (user_id, role) VALUES ($1, 'PLATFORM_SUPER_ADMIN')`, [
      platformUser,
    ]);
  }, 60_000);

  afterAll(async () => {
    jest.restoreAllMocks();
    if (ds?.isInitialized) {
      const tenants = orgs.map((o) => o.tenantId).filter(Boolean);
      for (const table of [
        'stock_counts',
        'order_shipments',
        'order_picks',
        'order_reservations',
        'inbound_receipts',
        'inventory_movements',
        'task_events',
        'task_effects',
        'tasks',
        'order_items',
        'orders',
        'inventory_items',
        'products',
        'organization_invitations',
      ]) {
        await query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, [tenants]);
      }
      await query(`DELETE FROM platform_audit_log WHERE actor_user_id = $1`, [platformUser]);
      await query(`DELETE FROM platform_admins WHERE user_id = $1`, [platformUser]);
      await query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [[...tenants, platformTenant]]);
    }
    await app?.close();
  });

  const login = async (slug: string, email: string) =>
    (await ok('post', 'auth/login', '', { email, password, tenantSlug: slug })).accessToken;

  step(
    '1-2. the platform creates an organisation and its administrator accepts the invitation',
    async () => {
      platform = await login(`synthetic-cycle-p-${tag}`, `platform-${tag}@example.invalid`);
      await both(async (org) => {
        const command = {
          name: `Synthetic ${org.slug}`,
          slug: org.slug,
          operationalProfile: 'WMS',
          industryProfile: 'RETAIL',
          provisioningKey: org.slug,
        };
        org.tenantId = (await ok('post', 'platform/organizations', platform, command)).tenantId;
        // The answer was lost and the button was pressed again.
        const again = await ok('post', 'platform/organizations', platform, command);
        expect(again.tenantId).toBe(org.tenantId);
        const path = `platform/organizations/${org.tenantId}`;
        await ok('post', `${path}/activate`, platform, { timeZone: 'Asia/Vladivostok' });
        const email = `admin-${org.slug}@example.invalid`;
        const invitation = await ok('post', `${path}/invitations`, platform, {
          email,
          firstName: 'Анна',
          lastName: 'Главная',
        });
        const accept = { token: invitation.token, password };
        await ok('post', 'auth/invitations/accept', '', accept);
        expect((await send('post', 'auth/invitations/accept', '', accept)).status).toBe(401);
        org.admin = await login(org.slug, email);
      })();
    },
  );

  step(
    '2-4. the administrator adds the warehouse, its zones and cells, and the employees',
    both(async (org) => {
      const warehouse = { name: 'Основной', code: 'MAIN' };
      org.warehouseId = (await ok('post', 'warehouses', org.admin, warehouse)).id;
      const path = `warehouses/${org.warehouseId}`;
      org.cells = {};
      for (const [code, type, cells] of [
        ['RCV', 'RECEIVING', ['DOCK']],
        ['STO', 'STORAGE', ['A-01-1', 'A-01-2', 'A-02-1']],
      ] as const) {
        const zone = await ok('post', `${path}/zones`, org.admin, { name: code, code, type });
        await ok('post', `${path}/cells/bulk`, org.admin, {
          zoneId: zone.id,
          cells: cells.map((cell) => {
            const [aisle, bay, level] = cell.split('-');
            return { code: cell, barcode: `C-${cell}`, aisle, bay, level };
          }),
        });
        const twice = { zoneId: zone.id, cells: [{ code: 'NEW', barcode: `C-${cells[0]}` }] };
        expect((await send('post', `${path}/cells/bulk`, org.admin, twice)).status).toBe(409);
        for (const cell of await ok('get', `${path}/zones/${zone.id}/cells`, org.admin)) {
          org.cells[cell.code] = cell.id;
        }
      }
      expect(Object.keys(org.cells)).toHaveLength(4);

      const hire = async (name: string, role: string, pin?: string) =>
        ok('post', 'employees', org.admin, {
          email: `${name}-${org.slug}@example.invalid`,
          password,
          pin,
          firstName: name,
          lastName: 'Тестовый',
          role,
          warehouseId: org.warehouseId,
        });
      org.managerId = (await hire('manager', 'MANAGER')).id;
      org.manager = await login(org.slug, `manager-${org.slug}@example.invalid`);
      org.workers = [];
      org.workerIds = [];
      for (const [name, pin] of [
        ['ivan', '482915'],
        ['oleg', '739164'],
      ]) {
        org.workerIds.push((await hire(name, 'WORKER', pin)).id);
        const session = await ok('post', 'auth/mobile-pin', '', {
          email: `${name}-${org.slug}@example.invalid`,
          pin,
          tenantSlug: org.slug,
        });
        org.workers.push(session.accessToken);
      }
    }),
  );

  step(
    '4a. a zone is renamed; only a zone nobody worked in is deleted, together with its cells',
    both(async (org) => {
      const path = `warehouses/${org.warehouseId}/zones`;
      const zone = await ok('post', path, org.admin, { name: 'Лишняя', code: 'TMP' });
      await ok('post', `warehouses/${org.warehouseId}/cells/bulk`, org.admin, {
        zoneId: zone.id,
        cells: [{ code: 'T-1' }, { code: 'T-2' }],
      });
      const change = { name: 'Возвраты', type: 'RETURNS' };
      expect(await ok('patch', `${path}/${zone.id}`, org.admin, change)).toMatchObject({
        ...change,
        code: 'TMP',
      });
      expect((await send('patch', `${path}/${zone.id}`, org.admin, { code: 'NEW' })).status).toBe(
        400,
      );

      const other = orgs.find((o) => o !== org)!;
      for (const [token, status] of [
        [org.manager, 403],
        [other.admin, 404],
      ] as const) {
        expect((await send('patch', `${path}/${zone.id}`, token, change)).status).toBe(status);
        expect((await send('delete', `${path}/${zone.id}`, token)).status).toBe(status);
      }

      const [{ id: task }] = await query(
        `INSERT INTO tasks (tenant_id, warehouse_id, type, title, to_cell_id)
         SELECT tenant_id, warehouse_id, 'TRANSFER', 'T', id FROM cells WHERE zone_id = $1 AND code = 'T-2'
         RETURNING id`,
        [zone.id],
      );
      const refused = await send('delete', `${path}/${zone.id}`, org.admin);
      expect(refused.status).toBe(409);
      expect(refused.body.message).toMatch(/Зону нельзя удалить/);
      await query(`DELETE FROM tasks WHERE id = $1`, [task]);

      expect((await send('delete', `${path}/${zone.id}`, org.admin)).status).toBe(204);
      expect((await send('delete', `${path}/${zone.id}`, org.admin)).status).toBe(404);
      expect(await query(`SELECT id FROM cells WHERE zone_id = $1`, [zone.id])).toEqual([]);
      const left = await ok('get', path, org.admin);
      expect(left.map((z: { code: string }) => z.code).sort()).toEqual(['RCV', 'STO']);
    }),
  );

  step(
    '4b. a deactivated employee is brought back while the plan has a place',
    both(async (org) => {
      const [worker] = org.workerIds;
      await ok('post', `employees/${worker}/deactivate`, org.manager);
      // Only a list that asks for them shows people to bring back.
      const listed = async (params: string) =>
        (await ok('get', `users?limit=100${params}`, org.manager)).items
          .filter((u: { id: string }) => u.id === worker)
          .map((u: { isActive: boolean }) => u.isActive);
      expect([await listed(''), await listed('&includeInactive=true')]).toEqual([[], [false]]);
      const limit = (max: number | null) =>
        query(
          `UPDATE tenants SET max_users = $2, plan_assigned_at = CASE WHEN $2::int IS NOT NULL THEN now() END WHERE id = $1`,
          [org.tenantId, max],
        );
      await limit(3);
      const refused = await send('post', `employees/${worker}/activate`, org.manager);
      expect([refused.status, refused.body.code]).toEqual([409, 'PLAN_USER_LIMIT']);
      expect(refused.body.message).toMatch(/предел тарифа/);
      await limit(null);
      const other = orgs.find((o) => o !== org)!;
      expect((await send('post', `employees/${worker}/activate`, other.admin)).status).toBe(404);
      await ok('post', `employees/${worker}/activate`, org.manager);
      const session = await ok('post', 'auth/mobile-pin', '', {
        email: `ivan-${org.slug}@example.invalid`,
        pin: '482915',
        tenantSlug: org.slug,
      });
      org.workers[0] = session.accessToken;
    }),
  );

  step(
    '5. the product list is imported; importing it again adds nothing',
    both(async (org) => {
      const { key } = await ok('post', 'integration-keys', org.admin, {
        name: 'ERP',
        canWrite: true,
      });
      const load = async () =>
        (
          await request(app.getHttpServer())
            .put('/api/v1/integration/products')
            .set('X-API-Key', key)
            .send({
              items: ['MILK', 'PHONE', 'JUICE'].map((sku, i) => ({
                sku,
                name: `Товар ${sku}`,
                barcode: `460123456789${i}`,
                weight: 1,
                volume: 0.001,
              })),
            })
            .expect(200)
        ).body.data;
      expect(await load()).toMatchObject({ created: 3 });
      expect(await load()).toMatchObject({ created: 0, updated: 3 });
      const list = (await ok('get', 'inventory/products', org.manager)).items;
      org.products = Object.fromEntries(list.map((p: any) => [p.sku, p.id]));
      expect(Object.keys(org.products).sort()).toEqual(['JUICE', 'MILK', 'PHONE']);
    }),
  );

  step(
    '6-7. a supply is confirmed and its receiving tasks appear by themselves',
    both(async (org) => {
      const supply = await ok('post', 'orders', org.manager, {
        warehouseId: org.warehouseId,
        type: 'INBOUND',
        orderNumber: 'IN-1',
        items: [
          { productId: org.products.MILK, requestedQuantity: 10 },
          { productId: org.products.PHONE, requestedQuantity: 1 },
          { productId: org.products.JUICE, requestedQuantity: 5 },
        ],
      });
      org.supply = supply.id;
      expect(await freeTasks(org, 'RECEIVE')).toEqual([]);
      const confirm = () => send('post', `orders/${org.supply}/confirm`, org.manager);
      const results = await statuses([confirm(), confirm()]);
      expect(results[0]).toBe(200);
      expect(results[1]).toBeGreaterThanOrEqual(400);
      expect((await freeTasks(org, 'RECEIVE')).map((t) => t.quantity).sort()).toEqual([1, 10, 5]);
    }),
  );

  const receiving = async (org: Org, sku: string) =>
    (await freeTasks(org, 'RECEIVE')).find((t) => t.productId === org.products[sku])!;

  step(
    '8-11. goods are received by scan: lots, a serial, a part, the rest, and a refused shortage',
    both(async (org) => {
      const [ivan, oleg] = org.workers;
      const dock = org.cells.DOCK;

      // Both take the same task: one of them gets it.
      const milk = await receiving(org, 'MILK');
      const claims = await Promise.all(
        [ivan, oleg].map((w) => send('post', `tasks/${milk.id}/claim`, w)),
      );
      const [won, lost] = claims.map((r) => r.status).sort();
      expect(won).toBe(200);
      expect([403, 409]).toContain(lost); // 403 when the task was already the other worker's at the read
      const winner = claims[0].status === 200 ? ivan : oleg;
      const done = operation('TASK_COMPLETE', {
        taskId: milk.id,
        cellId: dock,
        quantity: 4,
        lotNumber: 'LATE',
        expiryDate: '2099-12-31',
      });
      expect(await push(winner, operation('TASK_START', { taskId: milk.id }), done)).toEqual([
        'APPLIED',
        'APPLIED',
      ]);
      expect(await push(winner, done)).toEqual(['DUPLICATE']);
      expect(await stock(org)).toEqual({ LATE: [4, 0] });

      const rest = await receiving(org, 'MILK');
      expect(rest.quantity).toBe(6);
      const soon = { cellId: dock, quantity: 6, lotNumber: 'SOON', expiryDate: '2099-01-31' };
      expect(await scan(oleg, rest.id, soon)).toBe('APPLIED');
      expect(await receiving(org, 'MILK')).toBeUndefined();

      const phone = { cellId: dock, quantity: 1, serialNumber: 'SN-1' };
      expect(await scan(ivan, (await receiving(org, 'PHONE')).id, phone)).toBe('APPLIED');

      // Three of five came. The worker refuses the other two,
      const juice = await receiving(org, 'JUICE');
      expect(await scan(ivan, juice.id, { cellId: dock, quantity: 3 })).toBe('APPLIED');
      const missing = await receiving(org, 'JUICE');
      await ok('post', `tasks/${missing.id}/claim`, ivan);
      expect(
        await push(
          ivan,
          operation('TASK_START', { taskId: missing.id }),
          operation('TASK_FAIL', { taskId: missing.id, notes: 'Недостача количества' }),
        ),
      ).toEqual(['APPLIED', 'APPLIED']);
      expect(await freeTasks(org, 'RECEIVE')).toEqual([]);

      const receipts = await ok('get', `orders/${org.supply}/receipts`, org.manager);
      expect(
        receipts.map((r: any) => [r.sku, r.accepted, r.discrepancy, r.lotNumber, r.note]),
      ).toEqual([
        ['MILK', 4, 6, 'LATE', null],
        ['MILK', 6, 0, 'SOON', null],
        ['PHONE', 1, 0, null, null],
        ['JUICE', 3, 2, null, null],
        ['JUICE', 0, 2, null, 'Недостача количества'],
      ]);
      // An extra receipt over a full line is refused.
      const line = (await order(org, org.supply)).items.find(
        (i: any) => i.productId === org.products.MILK,
      );
      const extra = await send(
        'post',
        `orders/${org.supply}/items/${line.id}/receive`,
        org.manager,
        { commandId: randomUUID(), warehouseId: org.warehouseId, actualQuantity: 1 },
      );
      expect(extra.status).toBe(422);
      await assertBooks(org, 14);
    }),
  );

  step(
    '12-13. goods are put away; the connection breaks half way and the same scan then goes through',
    both(async (org) => {
      const [ivan] = org.workers;
      const cellOf: Record<string, string> = { LATE: 'A-01-1', SOON: 'A-01-2' };
      const tasks = await freeTasks(org, 'PUT_AWAY');
      expect(tasks).toHaveLength(4);
      const late = tasks.find((t) => t.metadata.lotNumber === 'LATE')!;
      await ok('post', `tasks/${late.id}/claim`, ivan);
      const start = operation('TASK_START', { taskId: late.id });
      const place = operation('TASK_COMPLETE', {
        taskId: late.id,
        cellId: org.cells['A-01-1'],
        quantity: 4,
      });
      dropConnection(org, /UPDATE tasks SET status = 'COMPLETED'/); // the goods have moved by then
      expect(await push(ivan, start, place)).toEqual(['APPLIED', 'RETRY']);
      const inCell = async () =>
        (await ok('get', `warehouses/${org.warehouseId}/cell-map`, org.manager)).find(
          (c: any) => c.cellCode === 'A-01-1',
        ).totalQuantity;
      expect(await inCell()).toBe(0);
      expect(await push(ivan, start, place)).toEqual(['DUPLICATE', 'APPLIED']);
      expect(await inCell()).toBe(4);

      for (const task of tasks.filter((t) => t !== late)) {
        const cell = org.cells[cellOf[task.metadata.lotNumber] ?? 'A-02-1'];
        expect(await scan(ivan, task.id, { cellId: cell, quantity: task.quantity })).toBe(
          'APPLIED',
        );
      }
      const map = await ok('get', `warehouses/${org.warehouseId}/cell-map`, org.manager);
      expect(Object.fromEntries(map.map((c: any) => [c.cellCode, c.totalQuantity]))).toEqual({
        DOCK: 0,
        'A-01-1': 4,
        'A-01-2': 6,
        'A-02-1': 4,
      });
      await assertBooks(org, 14);
    }),
  );

  step(
    'goods that are too big for a cell are refused with a reason, in the office and from a terminal',
    both(async (org) => {
      const zone = (await ok('get', `warehouses/${org.warehouseId}/zones`, org.admin)).find(
        (z: any) => z.code === 'STO',
      );
      const limits = `warehouses/${org.warehouseId}/zones/${zone.id}/cells`;
      const small = { codeContains: 'A-01-2', lengthCm: 50, widthCm: 50, heightCm: 50 };
      expect((await send('patch', limits, org.workers[0], small)).status).toBe(403);
      expect((await send('patch', limits, org.admin, { ...small, widthCm: 0 })).status).toBe(400);
      expect((await send('patch', limits, org.admin, { codeContains: 'A' })).status).toBe(422);
      expect(await ok('patch', limits, org.admin, small)).toEqual({ updated: 1 });

      const phone = `inventory/products/${org.products.PHONE}`;
      const dimensions = { length: 200, width: 30, height: 30 };
      await ok('patch', phone, org.manager, { attributes: { dimensions } });
      const item = (
        await ok('get', `inventory?warehouseId=${org.warehouseId}`, org.manager)
      ).items.find((i: any) => i.serialNumber === 'SN-1');
      const move = {
        inventoryItemId: item.id,
        warehouseId: org.warehouseId,
        type: 'TRANSFER',
        quantity: 1,
        fromCellId: org.cells['A-02-1'],
        toCellId: org.cells['A-01-2'],
      };
      const message = 'Товар 200×30×30 см не помещается в ячейку A-01-2: 50×50×50 см';
      const refused = await send('post', 'inventory/move', org.manager, move);
      expect([refused.status, refused.body.message]).toEqual([422, message]);
      const { results } = await ok('post', 'sync/push', org.manager, {
        deviceId: 'tsd',
        operations: [operation('INVENTORY_MOVE', move)],
      });
      expect(results[0]).toMatchObject({ outcome: 'REJECTED', error: { message } });
      await assertBooks(org, 14);

      const free = { lengthCm: null, widthCm: null, heightCm: null };
      expect(await ok('patch', limits, org.admin, free)).toEqual({ updated: 3 });

      const rules = `optimization/warehouses/${org.warehouseId}/slotting/settings`;
      const saved = await ok('get', rules, org.manager);
      const wrong = await send('put', rules, org.manager, { ...saved, abcAPct: 96 });
      expect([wrong.status, wrong.body.message]).toEqual([
        422,
        'Порог класса A должен быть меньше порога класса B',
      ]);
      expect(await ok('put', rules, org.manager, { ...saved, abcAPct: 70 })).toMatchObject({
        abcAPct: 70,
      });
      expect((await send('get', rules, org.workers[0])).status).toBe(403);
    }),
  );

  step(
    'the server restarts in the middle of the day; people keep their sessions and work on',
    async () => {
      await app.close();
      await start();
      await both(async (org) => {
        await ok('get', 'auth/me', org.workers[0]);
      })();
    },
  );

  step(
    '14-16. two orders compete for the goods: one is reserved, earliest expiry first, with picking tasks',
    both(async (org) => {
      const create = async (orderNumber: string) =>
        (
          await ok('post', 'orders', org.manager, {
            warehouseId: org.warehouseId,
            type: 'OUTBOUND',
            orderNumber,
            customerName: 'Клиент',
            items: [
              { productId: org.products.MILK, requestedQuantity: 7 },
              { productId: org.products.PHONE, requestedQuantity: 1 },
            ],
          })
        ).id;
      const ids = [await create('OUT-1'), await create('OUT-2')];
      const results = await Promise.all(
        ids.map((id) => send('post', `orders/${id}/confirm`, org.manager)),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 422]);
      org.sale = ids[results.findIndex((r) => r.status === 200)];
      expect(await stock(org)).toEqual({
        LATE: [4, 1],
        SOON: [6, 6],
        'SN-1': [1, 1],
        plain: [3, 0],
      });
      const picks = await freeTasks(org, 'PICK');
      expect(
        picks
          .map((t) => [t.metadata.lotNumber ?? t.metadata.serialNumber, t.quantity])
          .sort()
          .map(String),
      ).toEqual(['LATE,1', 'SN-1,1', 'SOON,6']);
    }),
  );

  step(
    '17. picking is confirmed by scan; a wrong cell is refused; a picked part is shipped at once',
    both(async (org) => {
      const [ivan, oleg] = org.workers;
      const picks = await freeTasks(org, 'PICK');
      const soon = picks.find((t) => t.metadata.lotNumber === 'SOON')!;
      const wrong = { cellId: org.cells['A-02-1'], quantity: 4 };
      expect(await scan(ivan, soon.id, wrong)).toBe('REJECTED');
      const part = operation('TASK_COMPLETE', {
        taskId: soon.id,
        cellId: org.cells['A-01-2'],
        quantity: 4,
      });
      expect(await push(ivan, part)).toEqual(['APPLIED']);

      const ship = { commandId: randomUUID(), allowPartial: true };
      const path = `orders/${org.sale}/ship`;
      expect((await send('post', path, ivan, ship)).status).toBe(403);
      expect(await ok('post', path, org.manager, ship)).toMatchObject({ deducted: 4 });
      expect(await ok('post', path, org.manager, ship)).toMatchObject({ deducted: 0 });
      await assertBooks(org, 10);
      const { items } = await order(org, org.sale);
      expect(
        items.reduce((sum: number, i: { shippedQuantity: number }) => sum + i.shippedQuantity, 0),
      ).toBe(4);

      const left = await freeTasks(org, 'PICK');
      expect(left.map((t) => t.quantity).sort()).toEqual([1, 1, 2]);
      const [first, ...others] = left;
      await Promise.all([
        scan(ivan, first.id, {}).then((r) => expect(r).toBe('APPLIED')),
        (async () => {
          for (const task of others) expect(await scan(oleg, task.id, {})).toBe('APPLIED');
        })(),
      ]);
      expect((await order(org, org.sale)).status).toBe('PICKED');
    }),
  );

  step(
    '18-19. the order is packed and loaded by the scheme on the terminal',
    both(async (org) => {
      await ok('post', `orders/${org.sale}/start-packing`, org.manager);
      await ok('post', `orders/${org.sale}/mark-packed`, org.manager);
      const vehicle = await ok('post', 'optimization/vehicles', org.admin, {
        name: 'Газель',
        length: 300,
        width: 200,
        height: 180,
        maxPayloadKg: 1500,
      });
      const path = `optimization/warehouses/${org.warehouseId}/loading/tasks`;
      const { taskId } = await ok('post', path, org.manager, {
        vehicleId: vehicle.id,
        orders: [{ orderId: org.sale, stop: 1 }],
        acceptWarnings: true,
      });
      // The terminal sends how many boxes were marked; without the count the server refuses a planned load.
      const { quantity } = await ok('get', `tasks/${taskId}`, org.manager);
      expect(await scan(org.workers[1], taskId, { quantity })).toBe('APPLIED');
    }),
  );

  step(
    '20. the rest is shipped once, by a manager, although the first attempt fails and the next two race',
    both(async (org) => {
      const [task] = await freeTasks(org, 'SHIP');
      expect(task.quantity).toBe(4);
      expect((await send('post', `tasks/${task.id}/claim`, org.workers[0])).status).toBe(403);
      const assign = (userId: string) =>
        send('patch', `tasks/${task.id}/assign`, org.admin, { userId });
      expect((await assign(org.workerIds[0])).status).toBe(422);
      expect((await assign(org.managerId)).status).toBe(200);

      const ship = { commandId: randomUUID() };
      const web = (body: object) => send('post', `orders/${org.sale}/ship`, org.manager, body);
      dropConnection(org, /INSERT INTO order_shipments/);
      expect((await web(ship)).status).toBe(500);
      expect((await order(org, org.sale)).status).toBe('PACKED');
      await assertBooks(org, 10);

      await Promise.all([
        web(ship),
        web(ship),
        push(
          org.manager,
          operation('TASK_START', { taskId: task.id }),
          operation('TASK_COMPLETE', { taskId: task.id }),
        ),
      ]);
      expect((await order(org, org.sale)).status).toBe('SHIPPED');
      expect(await freeTasks(org, 'SHIP')).toEqual([]);
      expect(await stock(org)).toEqual({ LATE: [3, 0], plain: [3, 0] });
      await assertBooks(org, 6);
      await ok('post', `orders/${org.sale}/deliver`, org.manager);
    }),
  );

  step(
    '21-22. a count finds one unit missing; closing it twice posts the discrepancy once',
    both(async (org) => {
      org.countId = randomUUID();
      const create = { commandId: org.countId, warehouseId: org.warehouseId };
      expect((await send('post', 'inventory/counts', org.workers[0], create)).status).toBe(403);
      const sheet = await ok('post', 'inventory/counts', org.manager, create);
      const { warehouseId } = org;
      const path = `inventory/counts/${org.countId}`;
      await ok('post', `${path}/entries`, org.manager, {
        warehouseId,
        entries: sheet.items.map((line: any) => ({
          lineId: line.id,
          expectedQuantity: line.expectedQuantity,
          countedQuantity: line.expectedQuantity - (line.lotNumber === 'LATE' ? 1 : 0),
        })),
      });
      await assertBooks(org, 6);
      const close = () => send('post', `${path}/close`, org.manager, { warehouseId });
      expect(await statuses([close(), close()])).toEqual([200, 200]);
      expect(await stock(org)).toEqual({ LATE: [2, 0], plain: [3, 0] });
      await assertBooks(org, 5);
    }),
  );

  step(
    '22a. a wrong lot found by the customer is registered once, by a manager, and stock stays as it is',
    both(async (org) => {
      const path = `orders/${org.sale}/pick-errors`;
      const { picks } = await ok('get', path, org.manager);
      expect(picks.every((p: { taskId: string | null }) => p.taskId)).toBe(true);
      const { id: pickId, orderItemId, quantity, sku } = picks[0];
      const mistake = { pickId, type: 'WRONG_LOT', stage: 'AFTER_SHIPMENT', quantity: 1 };
      const post = (body: object, token = org.manager) => send('post', path, token, body);

      expect((await post(mistake, org.workers[0])).status).toBe(403);
      expect((await post({ ...mistake, type: 'OTHER' })).status).toBe(400);
      expect((await post({ ...mistake, quantity: 0 })).status).toBe(400);
      expect((await post({ ...mistake, quantity: quantity + 1 })).status).toBe(422);
      expect((await post({ ...mistake, pickId: randomUUID() })).status).toBe(422);
      const other = orgs.find((o) => o !== org)!;
      expect((await send('post', path, other.manager, mistake)).status).toBe(422);
      expect((await send('get', path, other.manager)).status).toBe(404);

      expect(await statuses([post(mistake), post(mistake)])).toEqual([201, 409]);
      // The second check finds the same mistake again.
      expect((await post({ ...mistake, stage: 'CONTROL' })).status).toBe(409);
      const { errors } = await ok('get', path, org.admin);
      expect(errors).toMatchObject([{ orderItemId, sku, type: 'WRONG_LOT', quantity: 1 }]);
      expect(errors[0].registeredByName).toBeTruthy();
      await assertBooks(org, 5);

      const kpi = await ok(
        'get',
        `analytics/performance?warehouseId=${org.warehouseId}`,
        org.manager,
      );
      const lines = new Set(picks.map((p: { orderItemId: string }) => p.orderItemId)).size;
      expect(kpi).toMatchObject({
        pickedLines: lines,
        wrongLines: 1,
        pickAccuracyPct: Math.floor((10_000 * (lines - 1)) / lines) / 100,
        pickTaskSuccessPct: 100,
      });
    }),
  );

  step(
    '23. the reports show what happened',
    both(async (org) => {
      const report = async (kind: string) =>
        (
          await ok(
            'get',
            `analytics/reports/${kind}?warehouseId=${org.warehouseId}&from=2020-01-01&to=2099-12-31`,
            org.manager,
          )
        ).rows as Array<Array<string | number | null>>;
      expect((await report('stock')).map((r) => [r[0], r[4], r[6]])).toEqual([
        ['JUICE', null, 3],
        ['MILK', 'LATE', 2],
      ]);
      const count = (rows: Array<Array<unknown>>, column: number) =>
        rows.reduce<Record<string, number>>(
          (sum, r) => ({ ...sum, [String(r[column])]: (sum[String(r[column])] ?? 0) + 1 }),
          {},
        );
      const movements = await report('movements');
      expect(count(movements, 1)).toEqual({
        Приход: 4,
        Перемещение: 4,
        Расход: 4,
        Корректировка: 1,
      });
      const shippedLots = movements.filter((r) => r[1] === 'Расход').map((r) => r[9]);
      expect(shippedLots.map(String).sort()).toEqual(['LATE', 'SOON', 'SOON', 'null']);
      expect((await report('orders')).map((r) => [r[1], r[2]].join(': ')).sort()).toEqual([
        'Входящий: Подтверждён',
        'Исходящий: Доставлен',
        'Исходящий: Черновик',
      ]);
      const people = await report('employees');
      expect(people.reduce((sum, r) => sum + Number(r[2]), 0)).toBe(1); // the refused receipt
      expect((await report('pick-errors')).map((r) => r[4])).toEqual(['Неверная партия']);
      const receipts = await report('receipts');
      expect(receipts.reduce((sum, r) => sum + Number(r[6]), 0)).toBe(
        movements.filter((r) => r[1] === 'Приход').reduce((sum, r) => sum + Number(r[4]), 0),
      );
      expect((await report('shipments')).reduce((sum, r) => sum + Number(r[3]), 0)).toBe(
        movements.filter((r) => r[1] === 'Расход').reduce((sum, r) => sum + Number(r[4]), 0),
      );
      expect((await report('counts')).reduce((sum, r) => sum + Number(r[11]), 0)).toBe(-1);
      expect((await report('optimization')).map((r) => r[1])).toEqual(['Погрузка']);
      const denied = await send(
        'get',
        `analytics/reports/kpi?warehouseId=${org.warehouseId}&from=2020-01-01&to=2099-12-31`,
        org.workers[0],
      );
      expect(denied.status).toBe(403);
      await ok('get', `analytics/dashboard?warehouseId=${org.warehouseId}`, org.manager);
    }),
  );

  step('a zone with history is not deleted', async () => {
    const [org] = orgs;
    const path = `warehouses/${org.warehouseId}/zones`;
    for (const zone of await ok('get', path, org.admin)) {
      expect((await send('delete', `${path}/${zone.id}`, org.admin)).status).toBe(409);
    }
  });

  step('neither organisation reaches the other one by id', async () => {
    const [a, b] = orgs;
    const command = { commandId: randomUUID(), warehouseId: b.warehouseId };
    for (const [method, path, body] of [
      ['get', `orders/${b.supply}`, undefined],
      ['get', `orders/${b.supply}/receipts`, undefined],
      ['post', `orders/${b.sale}/ship`, { commandId: randomUUID() }],
      ['get', `warehouses/${b.warehouseId}`, undefined],
      ['get', `inventory/products/${b.products.MILK}`, undefined],
      ['post', 'inventory/counts', command],
    ] as const) {
      const status = (await send(method, path, a.manager, body)).status;
      expect([path, [403, 404, 422].includes(status)]).toEqual([path, true]);
    }
    const foreign = await send('get', `inventory?warehouseId=${b.warehouseId}`, a.manager);
    expect(foreign.body.data?.items ?? []).toEqual([]);
    await assertBooks(b, 5);
  });
});
