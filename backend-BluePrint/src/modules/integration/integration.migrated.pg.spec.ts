import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import jwtConfig from '../../config/jwt.config';
import { runAsSystem, runRequest } from '../../shared/database/tenant-context';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { SubscriptionGuard } from '../../shared/subscription/subscription.guard';
import { exchange } from '../../../test/integration/exchange-client';
import { Test1cFile, toRequests } from '../../../test/integration/test-1c-adapter';
import { applyReceipt } from '../inventory/application/services/receive-stock';
import { OrderStatus } from '../orders/domain/entities/order.entity';
import { OrdersService } from '../orders/application/services/orders.service';
import { IntegrationLogService } from './integration-log.service';
import { IntegrationKeysService } from './integration-keys.service';

/**
 * Contract of the exchange API over real HTTP and PostgreSQL. External systems depend on these names,
 * codes and types: a change here is a breaking change. Gate: RUN_ORG_PG=1 and a migrated *_test database.
 */
(process.env.RUN_ORG_PG === '1' ? describe : describe.skip)(
  'integration API contract (PostgreSQL)',
  () => {
    const saved = { ...process.env };
    const [a, b] = [randomUUID(), randomUUID()];
    const users = { [a]: randomUUID(), [b]: randomUUID() };
    let app: INestApplication;
    let db: DataSource;
    let keys: IntegrationKeysService;
    let writeA: string;
    let readA: string;
    let writeB: string;

    const sql = (text: string, params: unknown[] = []) =>
      runAsSystem(async () => db.query(text, params));
    const http = () => request(app.getHttpServer());
    const get = (path: string, key = readA) =>
      http().get(`/api/v1/integration/${path}`).set('X-API-Key', key);
    const post = (body: object, key = writeA) =>
      http().post('/api/v1/integration/orders').set('X-API-Key', key).send(body);
    const put = (items: object[], key = writeA) =>
      http().put('/api/v1/integration/products').set('X-API-Key', key).send({ items });

    beforeAll(async () => {
      if (!process.env.ORDERS_PG_DATABASE?.endsWith('_test'))
        throw new Error('ORDERS_PG_DATABASE must end with _test');
      Object.assign(process.env, {
        ENV_FILE: '.env.none',
        APP_ENV: 'test',
        DB_SSL: 'false',
        DB_HOST: process.env.ORDERS_PG_HOST,
        DB_PORT: process.env.ORDERS_PG_PORT,
        DB_NAME: process.env.ORDERS_PG_DATABASE,
        DB_USER: process.env.ORDERS_PG_USER,
        DB_PASSWORD: process.env.ORDERS_PG_PASSWORD,
        JWT_SECRET: 'integration-test-secret-000000000001',
        JWT_REFRESH_SECRET: 'integration-test-secret-000000000002',
      });
      const { DatabaseModule } = await import('../../infrastructure/database/database.module');
      const { AuthModule } = await import('../auth/auth.module');
      const { EventBusService } = await import('../../infrastructure/event-bus/event-bus.service');
      const { IntegrationModule } = await import('./integration.module');
      const { configureApp } = await import('../../bootstrap');
      const moduleRef = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [jwtConfig] }),
          DatabaseModule,
          AuthModule,
          IntegrationModule,
        ],
        providers: [
          { provide: APP_GUARD, useClass: JwtAuthGuard },
          { provide: APP_GUARD, useClass: SubscriptionGuard },
        ],
      })
        .overrideProvider(EventBusService)
        .useValue({ publish: async () => undefined })
        .compile();
      app = moduleRef.createNestApplication({ logger: ['error'] });
      app.use((_req: unknown, _res: unknown, next: () => void) => runRequest(next)); // as in AppModule
      configureApp(app);
      await app.init();
      db = app.get(DataSource);
      keys = app.get(IntegrationKeysService);
      for (const t of [a, b]) {
        await sql(
          `INSERT INTO tenants (id, name, slug, subscription_status) VALUES ($1::uuid, 'T', $1::text, 'ACTIVE')`,
          [t],
        );
        await sql(
          `INSERT INTO users (id, tenant_id, email, first_name, last_name, role) VALUES ($1, $2, 'a@a.ru', 'A', 'A', 'SUPER_ADMIN')`,
          [users[t], t],
        );
        await sql(`INSERT INTO warehouses (tenant_id, name, code) VALUES ($1, 'Main', 'MAIN')`, [
          t,
        ]);
      }
      const make = (t: string, write: boolean) =>
        runAsSystem(async () => (await keys.create(t, users[t], 'ERP', write)).key as string);
      [writeA, readA, writeB] = [await make(a, true), await make(a, false), await make(b, true)];
    }, 90_000);

    afterAll(async () => {
      if (db)
        for (const t of [a, b]) {
          for (const table of [
            'tasks',
            'order_shipments',
            'order_picks',
            'order_reservations',
            'inbound_receipts',
            'inventory_movements',
            'order_items',
            'orders',
            'inventory_items',
            'products',
            'integration_log',
            'integration_keys',
          ]) {
            await sql(`DELETE FROM ${table} WHERE tenant_id = $1`, [t]);
          }
          await sql(`DELETE FROM tenants WHERE id = $1`, [t]);
        }
      await app?.close();
      process.env = saved;
    });

    it('stores only a hash, refuses unknown keys and does not let a read key write', async () => {
      const stored = JSON.stringify(
        await sql(`SELECT * FROM integration_keys WHERE tenant_id = $1`, [a]),
      );
      expect(stored).not.toContain(writeA);
      expect((await get('stock', 'inv_' + 'x'.repeat(43))).body).toMatchObject({
        success: false,
        code: 'API_KEY_INVALID',
      });
      expect((await http().get('/api/v1/integration/stock')).status).toBe(401);
      const refused = await put([{ sku: 'X', name: 'X' }], readA);
      expect([refused.status, refused.body.code]).toEqual([403, 'API_KEY_READ_ONLY']);
      // A key is not a user session: the key itself cannot create keys.
      expect((await http().get('/api/v1/integration-keys').set('X-API-Key', writeA)).status).toBe(
        401,
      );
    });

    it('a body of any shape is refused and journaled; it never leaves an unhandled rejection', async () => {
      const lost: unknown[] = [];
      const write = jest.spyOn(app.get(IntegrationLogService), 'write');
      // `String()` throws on such a value, and an unhandled rejection ends the API process.
      const items = [{ sku: { toString: 1, valueOf: 1 } }, null, 5] as never;
      expect((await put(items, readA)).status).toBe(403);
      expect((await put(items)).status).toBeGreaterThanOrEqual(400);
      expect(write).toHaveBeenCalledTimes(2);
      for (const call of write.mock.results) await call.value.catch((e: unknown) => lost.push(e));
      write.mockRestore();
      expect(lost).toEqual([]);
    });

    it('PUT products creates, then updates; fields that are not sent stay', async () => {
      const first = await put([
        { sku: 'a-1', name: 'Болт', barcode: '4600000000011', unit: 'BOX', weight: 0.5 },
        { sku: 'A-2', name: 'Гайка' },
      ]);
      expect([first.status, first.body.data]).toEqual([200, { created: 2, updated: 0 }]);
      expect((await put([{ sku: 'A-1', name: 'Болт М8' }])).body.data).toEqual({
        created: 0,
        updated: 1,
      });
      const [row] = await sql(
        `SELECT name, barcode, unit, weight::float8 FROM products WHERE tenant_id = $1 AND sku = 'A-1'`,
        [a],
      );
      expect(row).toEqual({ name: 'Болт М8', barcode: '4600000000011', unit: 'BOX', weight: 0.5 });
      expect((await put([{ sku: 'A-3', name: 'x', barcode: '4600000000011' }])).status).toBe(409);
      expect(
        (
          await put([
            { sku: 'A-4', name: 'x' },
            { sku: 'a-4', name: 'y' },
          ])
        ).status,
      ).toBe(422);
      expect((await put([{ sku: 'A-5', name: 'x', price: 5 }])).status).toBe(400);
    });

    it('PUT products keeps the unit of a product that is in stock, and writes nothing', async () => {
      const unitOf = async () =>
        (
          await sql(`SELECT name, unit FROM products WHERE tenant_id = $1 AND sku = 'UNIT-1'`, [a])
        )[0];
      const send = (unit?: string, name = 'Болт') => put([{ sku: 'UNIT-1', name, unit }]);
      expect((await send('PIECE')).status).toBe(200);
      const [item] = await sql(
        `INSERT INTO inventory_items (tenant_id, product_id, warehouse_id, quantity)
         SELECT p.tenant_id, p.id, w.id, 10 FROM products p JOIN warehouses w ON w.tenant_id = p.tenant_id
          WHERE p.tenant_id = $1 AND p.sku = 'UNIT-1' AND w.code = 'MAIN' RETURNING id`,
        [a],
      );
      const refused = await put([
        { sku: 'UNIT-2', name: 'Новый' },
        { sku: 'UNIT-1', name: 'Другой', unit: 'BOX' },
      ]);
      expect(refused.status).toBe(409);
      expect(refused.body.message).toMatch(/UNIT-1/);
      expect(await unitOf()).toEqual({ name: 'Болт', unit: 'PIECE' });
      expect(
        await sql(`SELECT 1 FROM products WHERE tenant_id = $1 AND sku = 'UNIT-2'`, [a]),
      ).toEqual([]);
      // The same unit, or none, is not a change.
      expect((await send('PIECE', 'Болт М8')).status).toBe(200);
      expect((await send(undefined, 'Болт М9')).status).toBe(200);

      const other = db.createQueryRunner();
      await other.startTransaction();
      // An order line being written holds the product by its foreign key; the exchange does not wait for it.
      await other.query(
        `SELECT 1 FROM products WHERE tenant_id = $1 AND sku = 'UNIT-1' FOR KEY SHARE`,
        [a],
      );
      expect((await send('PIECE')).status).toBe(200);
      await other.rollbackTransaction();
      // A receipt into the emptied cell is waited for, and its goods are seen.
      await sql(`UPDATE inventory_items SET quantity = 0 WHERE id = $1`, [item.id]);
      await other.startTransaction();
      await other.query(`UPDATE inventory_items SET quantity = 5 WHERE id = $1`, [item.id]);
      const late = send('BOX').then((r) => r);
      await new Promise((resolve) => setTimeout(resolve, 300));
      // The movement of the receipt refers to the product: no deadlock with the waiting exchange.
      await other.query(
        `INSERT INTO inventory_movements (tenant_id, product_id, warehouse_id, inventory_item_id, type, quantity)
         SELECT tenant_id, product_id, warehouse_id, id, 'INBOUND', 5 FROM inventory_items WHERE id = $1`,
        [item.id],
      );
      await other.commitTransaction();
      await other.release();
      const answer = await late;
      expect([answer.status, answer.body.code]).toEqual([409, 'CONFLICT']);
      await sql(`DELETE FROM inventory_movements WHERE inventory_item_id = $1`, [item.id]);
      await sql(`DELETE FROM inventory_items WHERE id = $1`, [item.id]);
      expect((await send('BOX')).status).toBe(200);
      expect(await unitOf()).toEqual({ name: 'Болт', unit: 'BOX' });
    });

    const order = (over: object = {}) => ({
      number: 'ERP-100',
      warehouse: 'MAIN',
      type: 'OUTBOUND',
      customerName: 'ООО Клиент',
      items: [
        { sku: 'A-1', quantity: 3 },
        { sku: 'A-2', quantity: 1 },
      ],
      ...over,
    });

    it('POST orders: 201 once, 200 for the same request (also at the same moment), 409 for other contents', async () => {
      const answers = await Promise.all(Array.from({ length: 5 }, () => post(order())));
      expect(answers.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 201]);
      expect((await sql(`SELECT count(*)::int n FROM orders WHERE tenant_id = $1`, [a]))[0].n).toBe(
        1,
      );
      expect(answers[0].body.data.order).toEqual({
        number: 'ERP-100',
        warehouse: 'MAIN',
        type: 'OUTBOUND',
        status: 'DRAFT',
        shippedAt: null,
        updatedAt: expect.any(String),
        items: [
          { sku: 'A-1', requested: 3, picked: 0, shipped: 0, received: 0 },
          { sku: 'A-2', requested: 1, picked: 0, shipped: 0, received: 0 },
        ],
      });
      expect((await post(order({ items: [{ sku: 'A-1', quantity: 4 }] }))).status).toBe(409);
      const unknown = await post(
        order({ number: 'ERP-101', items: [{ sku: 'NOPE', quantity: 1 }] }),
      );
      expect([unknown.status, unknown.body.message]).toEqual([
        422,
        'Артикул не найден или отключён: NOPE',
      ]);
      expect(
        (await post(order({ number: 'ERP-102', items: [{ sku: 'A-1', quantity: 0 }] }))).status,
      ).toBe(400);
    });

    it('GET stock pages by SKU and counts reserves', async () => {
      const [{ id: w }] = await sql(`SELECT id FROM warehouses WHERE tenant_id = $1`, [a]);
      await sql(
        `INSERT INTO inventory_items (tenant_id, warehouse_id, product_id, quantity, reserved_quantity)
       SELECT $1, $2, id, 10, CASE sku WHEN 'A-1' THEN 4 ELSE 0 END FROM products WHERE tenant_id = $1 AND sku IN ('A-1','A-2')`,
        [a, w],
      );
      const page = (await get('stock?warehouse=main&limit=1')).body.data;
      expect(page).toEqual({
        items: [{ sku: 'A-1', warehouse: 'MAIN', quantity: 10, reserved: 4, available: 6 }],
        next: 'A-1',
      });
      expect((await get('stock?limit=10&after=A-1')).body.data).toMatchObject({
        items: [{ sku: 'A-2', available: 10 }],
        next: null,
      });
      expect((await get('stock?warehouse=NONE')).status).toBe(404);
    });

    it('GET orders is a feed: a changed order comes again after the cursor', async () => {
      await post(order({ number: 'ERP-200', items: [{ sku: 'A-2', quantity: 2 }] }));
      expect((await get('orders')).body.data.items).toEqual([]); // the last seconds are held back
      const age = async (n: string, seconds: number, status = 'DRAFT') => {
        await sql(`ALTER TABLE orders DISABLE TRIGGER trg_orders_updated_at`);
        await sql(
          `UPDATE orders SET status = $3, updated_at = now() - make_interval(secs => $2) WHERE tenant_id = $4 AND order_number = $1`,
          [n, seconds, status, a],
        );
        await sql(`ALTER TABLE orders ENABLE TRIGGER trg_orders_updated_at`);
      };
      await age('ERP-100', 60);
      await age('ERP-200', 50);
      const first = (await get('orders?limit=1')).body.data;
      expect([first.items[0].number, first.hasMore]).toEqual(['ERP-100', true]);
      const second = (await get(`orders?cursor=${first.nextCursor}`)).body.data;
      expect(second.items.map((o: { number: string }) => o.number)).toEqual(['ERP-200']);
      await age('ERP-100', 10, 'CONFIRMED');
      const third = (await get(`orders?cursor=${second.nextCursor}`)).body.data;
      expect(third.items).toMatchObject([{ number: 'ERP-100', status: 'CONFIRMED' }]);
      expect((await get(`orders?cursor=${third.nextCursor}`)).body.data).toEqual({
        items: [],
        nextCursor: third.nextCursor,
        hasMore: false,
      });
      expect((await get('orders?cursor=broken')).status).toBe(422);
    });

    it('the feed waits for a change that takes longer than its delay instead of skipping it', async () => {
      const body = (number: string) => order({ number, items: [{ sku: 'A-2', quantity: 1 }] });
      await post(body('ERP-SLOW'));
      const slow = db.createQueryRunner();
      try {
        await runAsSystem(async () => {
          await slow.startTransaction();
          await slow.query(
            `UPDATE orders SET status = 'CONFIRMED' WHERE tenant_id = $1 AND order_number = 'ERP-SLOW'`,
            [a],
          );
        });
        await post(body('ERP-LATER'));
        await new Promise((resolve) => setTimeout(resolve, 5_500));
        const numbers = (page: { items: { number: string }[] }) => page.items.map((o) => o.number);
        const during = (await get('orders?limit=500')).body.data;
        expect(numbers(during)).not.toContain('ERP-LATER');
        await runAsSystem(() => slow.commitTransaction());
        const after = (await get(`orders?limit=500&cursor=${during.nextCursor}`)).body.data;
        expect(numbers(after)).toEqual(['ERP-SLOW', 'ERP-LATER']);
        expect(after.items[0].status).toBe('CONFIRMED');
      } finally {
        if (slow.isTransactionActive) await runAsSystem(() => slow.rollbackTransaction());
        await slow.release();
      }
    }, 20_000);

    it('a reader that loses answers while orders keep changing ends with the last state of each, nothing twice', async () => {
      const numbers = Array.from({ length: 12 }, (_, n) => `ERP-LIVE-${n}`);
      for (const number of numbers)
        await post(order({ number, items: [{ sku: 'A-2', quantity: 1 }] }));
      const statuses = ['CONFIRMED', 'IN_PICKING', 'PICKED'];
      const busy = (async () => {
        for (const status of statuses)
          for (const number of numbers) {
            // Every fourth change is written for longer than the next ones take.
            await sql(
              `WITH changed AS (UPDATE orders SET status = $3::order_status_enum WHERE tenant_id = $1 AND order_number = $2 RETURNING 1)
               SELECT pg_sleep($4) FROM changed`,
              [a, number, status, numbers.indexOf(number) % 4 ? 0.05 : 0.4],
            );
          }
      })();
      let done = false;
      const finished = busy.then(() => new Promise((r) => setTimeout(r, 5_500)));
      void finished.finally(() => (done = true));

      const seen: { number: string; status: string; updatedAt: string }[] = [];
      let cursor = '';
      for (let step = 0, last = false; !last; step++) {
        last = done;
        for (let more = true; more; ) {
          const { data } = (await get(`orders?limit=5${cursor && `&cursor=${cursor}`}`)).body;
          // Every third answer is lost on the way: the reader asks again from the saved cursor.
          if (step++ % 3 === 2) continue;
          seen.push(...data.items);
          cursor = data.nextCursor ?? '';
          more = data.hasMore;
        }
        await new Promise((r) => setTimeout(r, 200));
      }
      await finished;

      const live = seen.filter((o) => numbers.includes(o.number));
      expect(new Set(live.map((o) => `${o.number} ${o.updatedAt}`)).size).toBe(live.length);
      const final = Object.fromEntries(live.map((o) => [o.number, o.status]));
      expect(final).toEqual(Object.fromEntries(numbers.map((n) => [n, 'PICKED'])));
    }, 40_000);

    it('partial picks, shipments and receipts come to the feed with what really left and came', async () => {
      const orders = app.get(OrdersService, { strict: false });
      const by = users[a];
      const [{ id: w }] = await sql(`SELECT id FROM warehouses WHERE tenant_id = $1`, [a]);
      // The supply brings other goods: two commands on one stock row would simply wait for each other.
      await put([
        { sku: 'PART-1', name: 'Part' },
        { sku: 'PART-2', name: 'Part' },
      ]);
      await sql(
        `INSERT INTO inventory_items (tenant_id, warehouse_id, product_id, quantity)
         SELECT $1, $2, id, 10 FROM products WHERE tenant_id = $1 AND sku = 'PART-1'`,
        [a, w],
      );
      const items = (sku: string) => [{ sku, quantity: 10 }];
      await post(order({ number: 'PART-OUT', items: items('PART-1') }));
      await post(order({ number: 'PART-IN', type: 'INBOUND', items: items('PART-2') }));
      const found = await sql(
        `SELECT o.order_number AS number, o.id, i.id AS line FROM orders o JOIN order_items i ON i.order_id = o.id
          WHERE o.tenant_id = $1 AND o.order_number LIKE 'PART-%'`,
        [a],
      );
      const { 'PART-OUT': out, 'PART-IN': supply } = Object.fromEntries(
        found.map((o: { number: string }) => [o.number, o]),
      );
      const as = <T>(work: () => Promise<T>) => runAsSystem(work);
      await as(() => orders.transitionStatus(a, out.id, OrderStatus.CONFIRMED, by));
      await as(() => orders.transitionStatus(a, out.id, OrderStatus.IN_PICKING, by));
      await as(() => orders.transitionStatus(a, supply.id, OrderStatus.CONFIRMED, by));
      const pick = (quantity: number) =>
        as(() =>
          orders.pickLine(a, out.id, {
            commandId: randomUUID(),
            barcode: 'PART-1',
            quantity,
            performedBy: by,
          }),
        );
      const receipt = (actualQuantity: number) => ({
        commandId: randomUUID(),
        warehouseId: w,
        actualQuantity,
        performedBy: by,
      });
      const settle = () => new Promise((resolve) => setTimeout(resolve, 5_500));
      let cursor = '';
      const news = async () => {
        const { data } = (await get(`orders?limit=500${cursor && `&cursor=${cursor}`}`)).body;
        cursor = data.nextCursor;
        return Object.fromEntries(
          data.items.map((o: { number: string; status: string; items: object[] }) => [
            o.number,
            { status: o.status, ...o.items[0] },
          ]),
        );
      };
      await settle();
      expect(await news()).toMatchObject({ 'PART-OUT': { picked: 0 }, 'PART-IN': { received: 0 } });

      // The receipt is written slowly; the pick that started later is committed first and must wait for it.
      const slow = db.createQueryRunner();
      try {
        await as(() => slow.startTransaction());
        await as(() =>
          applyReceipt(slow.manager, {
            ...receipt(4),
            tenantId: a,
            orderId: supply.id,
            orderItemId: supply.line,
          }),
        );
        await pick(6);
        await settle();
        expect(await news()).toEqual({});
        await as(() => slow.commitTransaction());
      } finally {
        if (slow.isTransactionActive) await as(() => slow.rollbackTransaction());
        await slow.release();
      }
      expect(await news()).toEqual({
        'PART-IN': {
          ...{ status: 'CONFIRMED', sku: 'PART-2' },
          ...{ requested: 10, picked: 0, shipped: 0, received: 4 },
        },
        'PART-OUT': {
          ...{ status: 'IN_PICKING', sku: 'PART-1' },
          ...{ requested: 10, picked: 6, shipped: 0, received: 0 },
        },
      });

      await pick(4);
      await settle();
      expect(await news()).toMatchObject({ 'PART-OUT': { status: 'PICKED', shipped: 0 } });
      await as(() =>
        orders.shipOrder(a, out.id, {
          commandId: randomUUID(),
          allowPartial: true,
          quantity: 4,
          performedBy: by,
        }),
      );
      await as(() => orders.receiveLine(a, supply.id, supply.line, receipt(3)));
      await settle();
      expect(await news()).toMatchObject({
        'PART-OUT': { status: 'PICKED', picked: 10, shipped: 4 },
        'PART-IN': { status: 'CONFIRMED', received: 7 },
      });

      await as(() => orders.closeRemainder(a, out.id, by));
      await as(() => orders.closeRemainder(a, supply.id, by));
      const one = async (number: string) => (await get(`orders/${number}`)).body.data;
      expect(await one('PART-OUT')).toMatchObject({
        status: 'SHIPPED',
        items: [{ requested: 10, picked: 10, shipped: 4 }],
      });
      expect(await one('PART-IN')).toMatchObject({
        status: 'DELIVERED',
        items: [{ requested: 10, received: 7 }],
      });
    }, 60_000);

    it('any other contents of a known number are refused and change nothing', async () => {
      await sql(`INSERT INTO warehouses (tenant_id, name, code) VALUES ($1, 'Second', 'SECOND')`, [
        a,
      ]);
      const sent = order({ number: 'ЦБ-409' });
      expect((await post(sent)).status).toBe(201);
      const [one, two] = sent.items;
      for (const change of [
        { items: [one] },
        { items: [one, two, { sku: 'A-3', quantity: 1 }] },
        { items: [one, { ...two, quantity: 2 }] },
        { warehouse: 'SECOND' },
        { type: 'INBOUND' },
      ]) {
        await put([{ sku: 'A-3', name: 'Шайба' }]);
        const refused = await post({ ...sent, ...change });
        expect([change, refused.status, refused.body.code]).toEqual([change, 409, 'CONFLICT']);
      }
      // 1C may send the lines in another order and the number in another case: it is the same document.
      const same = await post({ ...sent, number: 'цб-409', items: [two, one] });
      expect([same.status, same.body.data.created]).toEqual([200, false]);
      const now = (await get(`orders/${encodeURIComponent('цб-409')}`)).body.data;
      expect(now).toMatchObject({ warehouse: 'MAIN', type: 'OUTBOUND', status: 'DRAFT' });
      expect(now.items.map((i: { requested: number }) => i.requested)).toEqual([3, 1]);
    });

    it('lines changed by an employee come to the feed, and the first contents are then refused', async () => {
      const orders = app.get(OrdersService, { strict: false });
      const sent = order({ number: 'EDITED' });
      await post(sent);
      const [{ id, goods }] = await sql(
        `SELECT o.id, jsonb_object_agg(p.sku, jsonb_build_object('line', i.id, 'product', p.id)) AS goods
           FROM orders o JOIN order_items i ON i.order_id = o.id JOIN products p ON p.id = i.product_id
          WHERE o.tenant_id = $1 AND o.order_number = 'EDITED' GROUP BY o.id`,
        [a],
      );
      const settle = () => new Promise((resolve) => setTimeout(resolve, 5_500));
      await settle();
      let cursor = (await get('orders?limit=500')).body.data.nextCursor;
      const news = async () => {
        await settle();
        const { data } = (await get(`orders?cursor=${cursor}`)).body;
        cursor = data.nextCursor;
        return data.items.map(
          (o: { number: string; items: { sku: string; requested: number }[] }) => [
            o.number,
            ...o.items.map((i) => `${i.sku}=${i.requested}`),
          ],
        );
      };
      await runAsSystem(() => orders.removeItem(a, id, goods['A-2'].line));
      expect(await news()).toEqual([['EDITED', 'A-1=3']]);
      const add = { productId: goods['A-1'].product, requestedQuantity: 3 };
      await runAsSystem(() => orders.addItem(a, id, add));
      expect(await news()).toEqual([['EDITED', 'A-1=3', 'A-1=3']]);
      // Two lines of one product are as many as the two products that were sent, but not the same goods.
      expect((await post(sent)).status).toBe(409);
      expect(
        (await post({ ...sent, items: [{ sku: 'A-1', quantity: 6 }] })).body.data,
      ).toMatchObject({ created: false });
    }, 30_000);

    it('an article or a name of spaces is refused', async () => {
      expect((await put([{ sku: '  ', name: 'x' }])).status).toBe(400);
      expect((await put([{ sku: 'BLANK', name: ' ' }])).status).toBe(400);
      expect(
        (await post(order({ number: 'BLANK', items: [{ sku: ' ', quantity: 1 }] }))).status,
      ).toBe(400);
      expect((await put([{ sku: 'NUL\u0000', name: 'x' }])).status).toBe(400);
    });

    it('organisations do not see or change each other', async () => {
      expect((await get('orders/ERP-100', writeB)).status).toBe(404);
      expect((await get('orders/erp-100')).body.data.number).toBe('ERP-100');
      expect((await get('stock', writeB)).body.data).toEqual({ items: [], next: null });
      expect((await put([{ sku: 'A-1', name: 'Чужой' }], writeB)).body.data).toEqual({
        created: 1,
        updated: 0,
      });
      expect(
        (await sql(`SELECT name FROM products WHERE tenant_id = $1 AND sku = 'A-1'`, [a]))[0].name,
      ).toBe('Болт М8');
    });

    const journal = (t: string, q = {}) =>
      runAsSystem(async () => app.get(IntegrationLogService).list(t, q)) as Promise<
        Record<string, unknown>[]
      >;
    /** The row is written after the answer has left. */
    const row = async (t: string, wanted: Record<string, unknown>) => {
      for (let i = 0; i < 50; i++) {
        const found = (await journal(t)).find((r) =>
          Object.entries(wanted).every(([k, v]) => r[k] === v),
        );
        if (found) return found;
        await new Promise((done) => setTimeout(done, 50));
      }
      throw new Error(`no journal row ${JSON.stringify(wanted)}`);
    };

    it('the journal keeps refusals without the key, the body or the customer, and settles them on success', async () => {
      const secret = 'Иванов Иван Иванович';
      const bad = order({
        number: 'ERP-400',
        customerName: secret,
        notes: secret,
        items: [{ sku: 'LATE-1', quantity: 1 }],
      });
      await post(bad);
      await post({ number: 'ERP-401', customerName: secret });
      await put([{ sku: 'X', name: secret }], readA);
      await get('stock?warehouse=NONE');
      const open = await row(a, { reference: 'ERP-400', status: 422 });
      expect(open).toMatchObject({
        operation: 'POST orders',
        keyName: 'ERP',
        items: 1,
        code: 'UNPROCESSABLE_ENTITY',
        resolvedAt: null,
      });
      await row(a, { reference: 'ERP-401', status: 400 });
      await row(a, { operation: 'PUT products', code: 'API_KEY_READ_ONLY' });
      await row(a, { operation: 'GET stock', status: 404 });

      await put([{ sku: 'LATE-1', name: 'Поздний' }]);
      expect((await post(bad)).status).toBe(201);
      await row(a, { reference: 'ERP-400', status: 201 });
      const settled = async () =>
        (await journal(a, { errors: 'true' })).every((r) => r.reference !== 'ERP-400');
      for (let i = 0; i < 50 && !(await settled()); i++)
        await new Promise((done) => setTimeout(done, 50));
      expect(await settled()).toBe(true);

      const stored = JSON.stringify(
        await sql(`SELECT * FROM integration_log WHERE tenant_id = $1`, [a]),
      );
      for (const hidden of [secret, writeA, readA]) expect(stored).not.toContain(hidden);
      expect(stored).not.toContain(
        '"operation":"GET stock","reference":null,"items":null,"status":200',
      );
      expect((await journal(b)).every((r) => r.reference !== 'ERP-400')).toBe(true);
      expect((await http().get('/api/v1/integration-keys/log')).status).toBe(401);
    });

    it('TEST adapter of 1C: what is refused is sent again after the correction, nothing doubles', async () => {
      await app.listen(0, '127.0.0.1');
      const { port } = app.getHttpServer().address();
      const options = {
        url: `http://127.0.0.1:${port}/api/v1/integration`,
        key: writeA,
        pauseMs: 1,
      };
      const example = readFileSync(
        join(__dirname, '../../../test/integration/test-1c-example.json'),
        'utf8',
      );
      const requests = toRequests(JSON.parse(example) as Test1cFile);
      const first = await exchange(requests, options);
      expect(first).toMatchObject({
        sent: 2,
        failed: [{ status: 422, request: { body: { number: 'T1C-000002' } } }],
      });
      await put([{ sku: 'T1C-3', name: 'Шайба' }]);
      const again = first.failed.map((f) => f.request);
      expect(await exchange(again, options)).toEqual({ sent: 1, failed: [] });
      expect(await exchange(requests, options)).toEqual({ sent: 3, failed: [] });
      const [{ n }] = await sql(
        `SELECT count(*)::int n FROM orders WHERE tenant_id = $1 AND order_number LIKE 'T1C-%'`,
        [a],
      );
      expect(n).toBe(2);

      // The server did the work, the connection broke before the answer: the client repeats and nothing doubles.
      let lost = 0;
      const breaking: typeof fetch = async (...args) => {
        const res = await fetch(...args);
        if (lost++ % 2 === 0) throw new Error('connection reset');
        return res;
      };
      const fresh = { path: 'orders' as const, method: 'POST' as const };
      const body = order({ number: 'T1C-LOST', items: [{ sku: 'T1C-3', quantity: 2 }] });
      const result = await exchange([{ ...fresh, body }], { ...options, fetch: breaking });
      expect([result, lost]).toEqual([{ sent: 1, failed: [] }, 2]);
      const orders = await sql(
        `SELECT i.requested_quantity::int AS quantity FROM orders o JOIN order_items i ON i.order_id = o.id
          WHERE o.tenant_id = $1 AND o.order_number = 'T1C-LOST'`,
        [a],
      );
      expect(orders).toEqual([{ quantity: 2 }]);
    });

    it('a finished licence reads and does not write', async () => {
      await sql(`UPDATE tenants SET license_ends_at = now() - interval '1 minute' WHERE id = $1`, [
        b,
      ]);
      expect((await get('stock', writeB)).status).toBe(200);
      expect((await put([{ sku: 'A-9', name: 'x' }], writeB)).body.code).toBe(
        'SUBSCRIPTION_READ_ONLY',
      );
    });

    it('an expired trial reads and does not write; a revoked key stops at once', async () => {
      await sql(
        `UPDATE tenants SET subscription_status = 'TRIAL', trial_started_at = now() - interval '31 days', trial_ends_at = now() - interval '1 day', activated_at = now() - interval '31 days' WHERE id = $1`,
        [a],
      );
      expect((await get('stock')).status).toBe(200);
      const refused = await post(order({ number: 'ERP-300' }));
      expect([refused.status, refused.body.code]).toEqual([403, 'SUBSCRIPTION_READ_ONLY']);
      const [{ id }] = await sql(
        `SELECT id FROM integration_keys WHERE tenant_id = $1 AND NOT can_write`,
        [a],
      );
      await runAsSystem(() => keys.revoke(a, id));
      expect((await get('stock')).status).toBe(401);
    });
  },
);
