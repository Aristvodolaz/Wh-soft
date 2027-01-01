import { INestApplication } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { AddressInfo } from 'net';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { runAsSystem } from '../src/shared/database/tenant-context';
import { createE2eApp } from './create-e2e-app';
import { exchange } from './integration/exchange-client';
import { needsPerson, reconcile } from './integration/reconcile';
import { Test1cFile, toRequests } from './integration/test-1c-adapter';

/**
 * A made-up 1C and the whole application over HTTP: documents are sent, the connection breaks in the middle, the
 * warehouse receives and ships a part, 1C reads the feed from a saved cursor across a restart, both books are compared.
 * This is not a check with a real 1C: the file format is invented (test-1c-adapter.ts).
 */
describe('Exchange with a made-up 1C (e2e)', () => {
  let app: INestApplication;
  let url: string;
  const tag = randomUUID().slice(0, 8);
  const password = `Synthetic-${tag}-Passw0rd!`;
  const tenant = randomUUID();
  const sql = (text: string, params: unknown[]) =>
    runAsSystem(() => app.get(DataSource).query(text, params));

  const start = async () => {
    app = await createE2eApp();
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/api/v1/integration`;
  };
  const ok = async (method: 'get' | 'post', path: string, token: string, body?: object) => {
    const call = request(app.getHttpServer())[method](`/api/v1/${path}`);
    if (token) void call.set('Authorization', `Bearer ${token}`);
    const res = await call.send(body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${res.text}`);
    return res.body.data;
  };

  const file: Test1cFile = {
    Номенклатура: [
      { Артикул: 'БОЛТ-8', Наименование: 'Болт М8', ЕдиницаИзмерения: 'шт' },
      { Артикул: 'ГАЙКА-8', Наименование: 'Гайка М8', ЕдиницаИзмерения: 'шт' },
    ],
    Документы: [
      {
        ...{ Номер: 'ЦБ-П-1', Вид: 'ПоступлениеТоваровУслуг', Склад: 'MAIN' },
        Товары: [
          { Артикул: 'БОЛТ-8', Количество: 100 },
          { Артикул: 'ГАЙКА-8', Количество: 40 },
        ],
      },
      {
        ...{ Номер: 'ЦБ-Р-1', Вид: 'РеализацияТоваровУслуг', Склад: 'MAIN' },
        Товары: [{ Артикул: 'БОЛТ-8', Количество: 30 }],
      },
      {
        ...{ Номер: 'ЦБ-Р-2', Вид: 'РеализацияТоваровУслуг', Склад: 'MAIN' },
        Товары: [{ Артикул: 'ГАЙКА-8', Количество: 10 }],
      },
    ],
    Остатки: [
      { Артикул: 'БОЛТ-8', Склад: 'MAIN', Количество: 70 },
      { Артикул: 'ГАЙКА-8', Склад: 'MAIN', Количество: 25 },
    ],
  };

  beforeAll(start, 60_000);
  afterAll(async () => {
    for (const table of [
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
    ])
      await sql(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenant]);
    await sql(`DELETE FROM tenants WHERE id = $1`, [tenant]);
    await app.close();
  });

  it('breaks in the middle, goes on without losses or doubles, and both books agree', async () => {
    await sql(
      `INSERT INTO tenants (id, name, slug, subscription_status) VALUES ($1, 'Synthetic 1C', $2, 'ACTIVE')`,
      [tenant, `synthetic-1c-${tag}`],
    );
    const email = `admin-${tag}@example.invalid`;
    await sql(
      `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active)
       VALUES ($1, $2, $3, $4, 'Анна', 'Главная', 'SUPER_ADMIN', true)`,
      [randomUUID(), tenant, email, await bcrypt.hash(password, 12)],
    );
    const { accessToken: admin } = await ok('post', 'auth/login', '', {
      ...{ email, password, tenantSlug: `synthetic-1c-${tag}` },
    });
    const { id: warehouseId } = await ok('post', 'warehouses', admin, {
      ...{ name: 'Основной', code: 'MAIN' },
    });
    const create = (canWrite: boolean) =>
      ok('post', 'integration-keys', admin, { name: '1C', canWrite });
    const key: string = (await create(true)).key;
    const reader: string = (await create(false)).key;

    // The goods and the first document went through; the answer to the second was lost and 1C stopped there.
    const requests = toRequests(file);
    let calls = 0;
    const dying: typeof fetch = async (...args) => {
      calls += 1;
      if (calls > 3) throw new Error('no network');
      const res = await fetch(...args);
      if (calls === 3) throw new Error('connection reset');
      return res;
    };
    const broken = await exchange(requests, { url, key, attempts: 1, fetch: dying });
    expect([broken.sent, broken.failed.map((f) => f.status)]).toEqual([2, [0, 0]]);
    expect((await reconcile(file, { url, key: reader })).map((r) => r.итог)).toEqual([
      ...['исполняется', 'исполняется', 'исполняется', 'нет в Инвентуме'],
      ...['остаток отличается на -70', 'остаток отличается на -25'],
    ]);
    // 1C starts again from the beginning of the same file.
    expect(await exchange(requests, { url, key })).toEqual({ sent: 4, failed: [] });

    const list = (await ok('get', 'orders?limit=100', admin)).items;
    expect(list.map((o: { orderNumber: string }) => o.orderNumber).sort()).toEqual([
      ...['ЦБ-П-1', 'ЦБ-Р-1', 'ЦБ-Р-2'],
    ]);
    const id = (number: string) =>
      list.find((o: { orderNumber: string }) => o.orderNumber === number).id as string;

    // 1C side of the feed: numbers are totals, so they replace what was known and are never added.
    interface Fed {
      number: string;
      status: string;
      updatedAt: string;
      items: { sku: string; shipped: number; received: number }[];
    }
    const book = new Map<string, string>();
    const seen: string[] = [];
    let cursor = '';
    const page = async () =>
      (
        await (
          await fetch(`${url}/orders?limit=1${cursor && `&cursor=${cursor}`}`, {
            headers: { 'X-API-Key': reader },
          })
        ).json()
      ).data as { items: Fed[]; nextCursor: string; hasMore: boolean };
    const apply = (orders: Fed[]) => {
      for (const o of orders) {
        seen.push(`${o.number} ${o.updatedAt}`);
        const done = o.items.map((i) => `${i.sku}=${i.shipped + i.received}`).join(' ');
        book.set(o.number, `${o.status} ${done}`);
      }
    };
    const read = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5_500));
      for (let more = true; more; ) {
        const data = await page();
        apply(data.items);
        cursor = data.nextCursor;
        more = data.hasMore;
      }
    };

    const receive = async (sku: string, actualQuantity: number) => {
      const { items } = await ok('get', `orders/${id('ЦБ-П-1')}`, admin);
      const line = items.find((i: { product: { sku: string } }) => i.product.sku === sku);
      await ok('post', `orders/${id('ЦБ-П-1')}/items/${line.id}/receive`, admin, {
        ...{ commandId: randomUUID(), warehouseId, actualQuantity },
      });
    };
    const pick = async (number: string, barcode: string, quantity: number) => {
      await ok('post', `orders/${id(number)}/confirm`, admin);
      await ok('post', `orders/${id(number)}/start-picking`, admin);
      const commandId = randomUUID();
      await ok('post', `orders/${id(number)}/picks`, admin, { commandId, barcode, quantity });
    };
    const ship = (number: string, quantity: number) =>
      ok('post', `orders/${id(number)}/ship`, admin, {
        ...{ commandId: randomUUID(), allowPartial: true, quantity },
      });

    await ok('post', `orders/${id('ЦБ-П-1')}/confirm`, admin);
    await receive('БОЛТ-8', 60);
    await read();
    expect(Object.fromEntries(book)).toEqual({
      'ЦБ-П-1': 'CONFIRMED БОЛТ-8=60 ГАЙКА-8=0',
      'ЦБ-Р-1': 'DRAFT БОЛТ-8=0',
      'ЦБ-Р-2': 'DRAFT ГАЙКА-8=0',
    });

    await receive('БОЛТ-8', 40);
    await receive('ГАЙКА-8', 35);
    await ok('post', `orders/${id('ЦБ-П-1')}/close-remainder`, admin); // 5 nuts did not come
    await pick('ЦБ-Р-1', 'БОЛТ-8', 30);
    await ship('ЦБ-Р-1', 20);
    await pick('ЦБ-Р-2', 'ГАЙКА-8', 10);
    await ship('ЦБ-Р-2', 10);
    await new Promise((resolve) => setTimeout(resolve, 5_500));
    // 1C applied a page and stopped before it saved the cursor; the server was restarted in the meantime.
    const lost = await page();
    apply(lost.items);
    await app.close();
    await start();
    await read();
    expect(Object.fromEntries(book)).toEqual({
      'ЦБ-П-1': 'DELIVERED БОЛТ-8=100 ГАЙКА-8=35',
      'ЦБ-Р-1': 'PICKED БОЛТ-8=20',
      'ЦБ-Р-2': 'SHIPPED ГАЙКА-8=10',
    });
    // The only thing that came twice is the page whose cursor was not saved.
    expect(seen.filter((change, i) => seen.indexOf(change) !== i)).toEqual(
      lost.items.map((o) => `${o.number} ${o.updatedAt}`),
    );

    await ship('ЦБ-Р-1', 10);
    await read();
    expect(book.get('ЦБ-Р-1')).toBe('SHIPPED БОЛТ-8=30');

    // The documents of 1C against the orders, the stock and the movements.
    const rows = await reconcile(file, { url, key: reader });
    expect(rows.map((r) => [r.документ, r.артикул, r.в1С, r.исполнено, r.итог])).toEqual([
      ['ЦБ-П-1', 'БОЛТ-8', 100, 100, 'совпадает'],
      ['ЦБ-П-1', 'ГАЙКА-8', 40, 35, 'недостача 5'],
      ['ЦБ-Р-1', 'БОЛТ-8', 30, 30, 'совпадает'],
      ['ЦБ-Р-2', 'ГАЙКА-8', 10, 10, 'совпадает'],
      ['остаток MAIN', 'БОЛТ-8', 70, 70, 'совпадает'],
      ['остаток MAIN', 'ГАЙКА-8', 25, 25, 'совпадает'],
    ]);
    expect(rows.filter(needsPerson)).toHaveLength(1);
    const moves = (await ok('get', `inventory/movements?warehouseId=${warehouseId}`, admin)).items;
    expect(
      moves.map((m: Record<string, unknown>) => `${m.type} ${m.sku} ${m.quantity}`).sort(),
    ).toEqual([
      ...['INBOUND БОЛТ-8 40', 'INBOUND БОЛТ-8 60', 'INBOUND ГАЙКА-8 35'],
      ...['OUTBOUND БОЛТ-8 10', 'OUTBOUND БОЛТ-8 20', 'OUTBOUND ГАЙКА-8 10'],
    ]);

    // The document was changed in 1C after it had been sent: refused, and the reconciliation shows it.
    file.Документы![2].Товары[0].Количество = 12;
    const changed = await exchange(toRequests({ Документы: file.Документы }), { url, key });
    expect([changed.sent, changed.failed.map((f) => [f.status, f.code])]).toEqual([
      2,
      [[409, 'CONFLICT']],
    ]);
    expect((await reconcile(file, { url, key: reader }))[3].итог).toBe('состав отличается');
  }, 120_000);
});
