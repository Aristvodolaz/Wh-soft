/**
 * Synthetic warehouse shift on a test stand: the office works in the real web, terminals through sync/push,
 * replenishment by its own schedule. Ends with the reconciliation of movements and stock by cell.
 *
 * Needs a migrated database with "test" in its name, the API on it with REPLENISHMENT_AUTO_ENABLED=1 and
 * REPLENISHMENT_AUTO_INTERVAL_MS=60000, and the web built for that API. The API may use the ordinary role;
 * this script adds a platform administrator and reads the books, so DB_* here is the owner.
 *
 *   PLAYWRIGHT=<module> API_URL=http://localhost:3000/api/v1 WEB_URL=http://localhost:3001 SHOTS=<folder> \
 *   DB_HOST= DB_PORT= DB_USER= DB_PASSWORD= DB_NAME=…test… node scripts/dev/training-shift.cjs
 */
const { randomUUID: u } = require('crypto');
const bcrypt = require('bcryptjs');
const { Client } = require('pg');
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const API = process.env.API_URL,
  WEB = process.env.WEB_URL,
  SHOTS = process.env.SHOTS || '.';
if (!/test/.test(process.env.DB_NAME ?? '')) throw new Error('DB_NAME must contain "test"');
const pw = 'Shift-' + u(),
  tag = u().slice(0, 6),
  slug = 'shift-' + tag;
const sql = async (text, params) => {
  const c = new Client({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    options: '-c app.system=on',
  });
  await c.connect();
  try {
    return (await c.query(text, params)).rows;
  } finally {
    await c.end();
  }
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
async function send(m, p, t, b) {
  const r = await fetch(API + '/' + p, {
    method: m,
    headers: { 'content-type': 'application/json', ...(t && { authorization: 'Bearer ' + t }) },
    body: b && JSON.stringify(b),
  });
  const x = await r.text();
  return { status: r.status, body: x ? JSON.parse(x) : {} };
}
async function ok(m, p, t, b) {
  const r = await send(m, p, t, b);
  if (r.status >= 300) throw Error(`${m} ${p}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data ?? r.body;
}
const eq = (what, a, b) => {
  const x = JSON.stringify(a),
    y = JSON.stringify(b);
  if (x !== y) throw Error(`${what}: получено ${x}, ожидалось ${y}`);
  log('✓', what, x);
};
let page;
const shot = (n) => page.screenshot({ path: `${SHOTS}/shift-${n}.png`, fullPage: true });
(async () => {
  const pt = u(),
    pu = u();
  await sql(`INSERT INTO tenants (id,name,slug) VALUES ($1,'Стенд: платформа',$2)`, [
    pt,
    'p-' + tag,
  ]);
  await sql(
    `INSERT INTO users (id,tenant_id,email,password_hash,first_name,last_name,role,is_active) VALUES ($1,$2,$3,$4,'Стенд','Платформа','SUPER_ADMIN',true)`,
    [pu, pt, `p-${tag}@example.invalid`, await bcrypt.hash(pw, 12)],
  );
  await sql(`INSERT INTO platform_admins (user_id,role) VALUES ($1,'PLATFORM_SUPER_ADMIN')`, [pu]);
  const login = async (s, e) =>
    (await ok('POST', 'auth/login', '', { email: e, password: pw, tenantSlug: s })).accessToken;
  const P = await login('p-' + tag, `p-${tag}@example.invalid`);
  const T = (
    await ok('POST', 'platform/organizations', P, {
      name: 'Учебный склад',
      slug,
      operationalProfile: 'WMS',
      industryProfile: 'RETAIL',
      provisioningKey: slug,
    })
  ).tenantId;
  await ok('POST', `platform/organizations/${T}/activate`, P, { timeZone: 'Europe/Moscow' });
  const inv = await ok('POST', `platform/organizations/${T}/invitations`, P, {
    email: `admin-${tag}@example.invalid`,
    firstName: 'Анна',
    lastName: 'Главная',
  });
  await ok('POST', 'auth/invitations/accept', '', { token: inv.token, password: pw });
  const A = await login(slug, `admin-${tag}@example.invalid`);
  const W = (await ok('POST', 'warehouses', A, { name: 'Основной', code: 'MAIN' })).id;
  const cells = {};
  for (const [code, type, list] of [
    ['RCV', 'RECEIVING', ['DOCK']],
    ['STO', 'STORAGE', [1, 2, 3, 4].flatMap((b) => [1, 2, 3].map((l) => `A-0${b}-${l}`))],
  ]) {
    const z = await ok('POST', `warehouses/${W}/zones`, A, { name: code, code, type });
    await ok('POST', `warehouses/${W}/cells/bulk`, A, {
      zoneId: z.id,
      cells: list.map((c) => {
        const [aisle, bay, level] = c.split('-');
        return { code: c, barcode: 'C-' + c, aisle, bay, level };
      }),
    });
    for (const c of await ok('GET', `warehouses/${W}/zones/${z.id}/cells`, A)) cells[c.code] = c.id;
  }
  const hire = (n, role, pin) =>
    ok('POST', 'employees', A, {
      email: `${n}-${tag}@example.invalid`,
      password: pw,
      pin,
      firstName: n,
      lastName: 'Учебный',
      role,
      warehouseId: W,
    });
  await hire('manager', 'MANAGER');
  const M = await login(slug, `manager-${tag}@example.invalid`);
  const workers = [];
  for (const [n, pin] of [
    ['ivan', '482915'],
    ['oleg', '739164'],
  ]) {
    await hire(n, 'WORKER', pin);
    workers.push(
      (
        await ok('POST', 'auth/mobile-pin', '', {
          email: `${n}-${tag}@example.invalid`,
          pin,
          tenantSlug: slug,
        })
      ).accessToken,
    );
  }
  log('организация, склад, 13 ячеек, руководитель и 2 кладовщика заведены');
  const op = (type, payload) => ({
    opId: u(),
    type,
    occurredAt: new Date().toISOString(),
    payload,
  });
  let ops = 0;
  const push = async (t, ...o) => {
    ops += o.length;
    return (await ok('POST', 'sync/push', t, { deviceId: 'tsd', operations: o })).results;
  };
  const claim = (t, id) => ok('POST', `tasks/${id}/claim`, t);
  const scan = async (t, id, p) => {
    await claim(t, id);
    const r = await push(
      t,
      op('TASK_START', { taskId: id }),
      op('TASK_COMPLETE', { taskId: id, ...p }),
    );
    if (r[1].outcome !== 'APPLIED') throw Error('скан: ' + JSON.stringify(r));
    return r;
  };
  const tasks = async (type, st = 'PENDING') =>
    (await ok('GET', `tasks?warehouseId=${W}&type=${type}&status=${st}&limit=100`, A)).items;
  // ── офис: вход и импорт товаров
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: 'ru-RU' });
  page = await ctx.newPage();
  page.setDefaultTimeout(12000);
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  page.on('response', (r) => {
    if (r.status() >= 500) errs.push(r.status() + ' ' + r.url());
  });
  const btn = (name, o = {}) => page.getByRole('button', { name, ...o });
  await page.goto(WEB + '/login');
  await page.getByPlaceholder('company-slug').fill(slug);
  await page.getByPlaceholder('user@company.com').fill(`manager-${tag}@example.invalid`);
  await page.getByPlaceholder('••••••••').fill(pw);
  await btn('Войти').click();
  await page.waitForURL((x) => !x.pathname.startsWith('/login'));
  await page.goto(WEB + '/inventory/products');
  await btn('Импорт CSV').click();
  const skus = ['MILK', 'JUICE', 'BREAD', 'RICE', 'SALT', 'SOAP'];
  await page
    .getByLabel('Файл CSV')
    .setInputFiles({
      name: 'p.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        '\ufeffsku;name;barcode;weight\r\n' +
          skus.map((s, i) => `${s};Товар ${s};460123456789${i};1,5`).join('\r\n'),
      ),
    });
  await btn(/^Импортировать/).click();
  await page
    .getByText(/Импортировано: 6/)
    .first()
    .waitFor();
  const prod = Object.fromEntries(
    (await ok('GET', 'inventory/products', M)).items.map((p) => [p.sku, p.id]),
  );
  eq('товары из файла в вебе', Object.keys(prod).length, 6);
  // ── офис: поставка и её строки в вебе
  const newOrder = async (type, no, items) => {
    await page.goto(WEB + '/orders');
    await btn('Создать заказ').click();
    const d = page.getByRole('dialog');
    await d.getByLabel('Склад').selectOption(W);
    await d.getByLabel('Тип').selectOption(type);
    await d.getByLabel('Номер заказа').fill(no);
    await btn('Создать', { exact: true }).click();
    await page
      .getByText('Заказ создан')
      .first()
      .waitFor({ timeout: 8000 })
      .catch(() => {});
    const id = (await ok('GET', 'orders?limit=100', M)).items.find((o) => o.orderNumber === no).id;
    await page.goto(`${WEB}/orders/${id}`);
    for (const [s, q] of items) {
      await btn(/Добавить/)
        .first()
        .click();
      const m = page.getByRole('dialog');
      await m
        .getByRole('textbox', { name: 'Поиск товара' })
        .or(m.getByRole('searchbox', { name: 'Поиск товара' }))
        .first()
        .fill(s);
      await m.getByRole('radio').first().waitFor();
      await wait(600);
      await m.getByText(`Товар ${s}`).first().click();
      await m.getByLabel('Количество').fill(String(q));
      await m.getByRole('button', { name: 'Добавить', exact: true }).click();
      await m.waitFor({ state: 'hidden' });
    }
    await btn('Подтвердить').click();
    await btn('Подтвердить').waitFor({ state: 'hidden' });
    return id;
  };
  const supply = await newOrder('INBOUND', 'IN-1', [
    ['MILK', 26],
    ['JUICE', 26],
    ['BREAD', 20],
  ]);
  const s2 = (
    await ok('POST', 'orders', M, {
      warehouseId: W,
      type: 'INBOUND',
      orderNumber: 'IN-2',
      items: ['RICE', 'SALT', 'SOAP'].map((s) => ({ productId: prod[s], requestedQuantity: 20 })),
    })
  ).id;
  await ok('POST', `orders/${s2}/confirm`, M);
  log('поставка IN-1 создана и подтверждена в вебе, IN-2 — по API');
  // ── терминалы: приёмка и размещение, SOAP приехал не весь
  const skuOf = Object.fromEntries(Object.entries(prod).map(([s, i]) => [i, s]));
  let n = 0;
  for (;;) {
    const list = await tasks('RECEIVE');
    if (!list.length) break;
    const t = list[0],
      s = skuOf[t.productId],
      w = workers[n++ % 2];
    if (s === 'SOAP' && t.quantity < 20) {
      await claim(w, t.id);
      const r = await push(
        w,
        op('TASK_START', { taskId: t.id }),
        op('TASK_FAIL', { taskId: t.id, notes: 'Недостача количества' }),
      );
      eq(
        'недостача 2 шт. записана',
        r.map((x) => x.outcome),
        ['APPLIED', 'APPLIED'],
      );
      continue;
    }
    const q = s === 'SOAP' ? 18 : t.quantity === 26 ? 12 : t.quantity;
    await scan(w, t.id, { cellId: cells.DOCK, quantity: q });
  }
  const put = {
    MILK: ['A-01-1', 'A-03-1'],
    JUICE: ['A-01-2', 'A-03-2'],
    BREAD: ['A-02-1'],
    RICE: ['A-02-2'],
    SALT: ['A-02-3'],
    SOAP: ['A-04-1'],
  };
  for (const t of await tasks('PUT_AWAY')) {
    const s = skuOf[t.productId];
    const c = t.quantity === 14 ? put[s][1] : put[s][0];
    await scan(workers[n++ % 2], t.id, { cellId: cells[c], quantity: t.quantity });
  }
  const stock = async () =>
    Object.fromEntries(
      (
        await sql(
          `SELECT p.sku||'@'||c.code k, i.quantity q, i.reserved_quantity r FROM inventory_items i JOIN products p ON p.id=i.product_id JOIN cells c ON c.id=i.cell_id WHERE i.tenant_id=$1 AND i.quantity>0 ORDER BY 1`,
          [T],
        )
      ).map((r) => [r.k, r.q]),
    );
  eq(
    'остаток после размещения',
    Object.values(await stock()).reduce((a, x) => a + x, 0),
    26 + 26 + 20 + 20 + 20 + 18,
  );
  // ── офис: история продаж файлом; дальше пополнение должно сработать само
  const day = (i) => new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
  let csv = 'артикул;дата;количество\r\n';
  for (let i = 1; i <= 120; i++)
    for (const s of ['MILK', 'JUICE']) csv += `${s};${day(i)};${9 + ((i * 7) % 3)}\r\n`;
  await page.goto(WEB + '/analytics/recommendations');
  await page
    .getByLabel('Файл истории спроса')
    .setInputFiles({ name: 'd.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page
    .getByRole('dialog')
    .getByRole('button', { name: /^Загрузить/ })
    .click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  eq(
    'история спроса загружена в вебе',
    (await ok('GET', `optimization/warehouses/${W}/demand-history`, M)).rows,
    240,
  );
  const tHist = Date.now();
  // ── заказы
  const pick = async (id, wrong) => {
    for (const t of (await tasks('PICK')).filter(
      (t) => t.orderId === id || t.metadata?.orderId === id,
    )) {
      const w = workers[n++ % 2];
      if (wrong) {
        await claim(w, t.id);
        const r = await push(
          w,
          op('TASK_START', { taskId: t.id }),
          op('TASK_COMPLETE', { taskId: t.id, cellId: cells['A-04-3'], quantity: t.quantity }),
        );
        eq('скан чужой ячейки отклонён', r[1].outcome, 'REJECTED');
        eq(
          'повтор с верной ячейкой',
          (
            await push(
              w,
              op('TASK_COMPLETE', { taskId: t.id, cellId: t.fromCellId, quantity: t.quantity }),
            )
          )[0].outcome,
          'APPLIED',
        );
        wrong = false;
      } else await scan(w, t.id, { cellId: t.fromCellId, quantity: t.quantity });
    }
    eq('заказ собран', (await ok('GET', 'orders/' + id, M)).status, 'PICKED');
  };
  const sale = await newOrder('OUTBOUND', 'OUT-1', [
    ['MILK', 6],
    ['BREAD', 5],
  ]);
  log('OUT-1 создан в вебе');
  await pick(sale, true);
  await page.goto(`${WEB}/orders/${sale}`);
  await btn('Начать упаковку').click();
  await btn('Упаковка завершена').click();
  await btn('Отгрузить').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Отгрузить' }).click();
  await btn('Доставлен').waitFor();
  const other = [];
  for (const [no, items] of [
    ['OUT-2', { JUICE: 5, RICE: 4 }],
    ['OUT-3', { SALT: 3, SOAP: 2 }],
    ['OUT-4', { MILK: 2, JUICE: 2, BREAD: 1 }],
  ]) {
    const id = (
      await ok('POST', 'orders', M, {
        warehouseId: W,
        type: 'OUTBOUND',
        orderNumber: no,
        customerName: 'Клиент',
        items: Object.entries(items).map(([s, q]) => ({
          productId: prod[s],
          requestedQuantity: q,
        })),
      })
    ).id;
    await ok('POST', `orders/${id}/confirm`, M);
    await pick(id);
    await ok('POST', `orders/${id}/ship`, M, { commandId: u() });
    other.push(id);
  }
  eq(
    'отгружено четыре заказа',
    (
      await sql(`SELECT count(*)::int n FROM orders WHERE tenant_id=$1 AND status='SHIPPED'`, [T])
    )[0].n,
    4,
  );
  // ── пополнение по расписанию: никто ничего не нажимал
  let rep = [];
  for (let i = 0; i < 45 && rep.length < 2; i++) {
    rep = await tasks('REPLENISH');
    if (rep.length < 2) await wait(2500);
  }
  eq('пополнение создано расписанием', rep.map((t) => skuOf[t.productId]).sort(), [
    'JUICE',
    'MILK',
  ]);
  log(`через ${Math.round((Date.now() - tHist) / 1000)} с после загрузки истории`);
  await page.goto(WEB + '/tasks');
  await page
    .locator(':visible')
    .getByText(/^Пополн/)
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: 10000 });
  await shot('tasks');
  for (const t of rep) {
    const before = await stock();
    await scan(workers[n++ % 2], t.id, { cellId: t.toCellId, quantity: t.quantity });
    log(
      'пополнение',
      skuOf[t.productId],
      t.quantity,
      JSON.stringify(before),
      '→',
      JSON.stringify(await stock()),
    );
  }
  const o5 = (
    await ok('POST', 'orders', M, {
      warehouseId: W,
      type: 'OUTBOUND',
      orderNumber: 'OUT-5',
      items: [{ productId: prod.MILK, requestedQuantity: 10 }],
    })
  ).id;
  await ok('POST', `orders/${o5}/confirm`, M);
  await pick(o5);
  await ok('POST', `orders/${o5}/ship`, M, { commandId: u() });
  // ── ошибка отбора, найденная клиентом
  await page.goto(`${WEB}/orders/${sale}`);
  await btn(/ошибк/i).first().click();
  const d = page.getByRole('dialog');
  await d.getByLabel('Отбор').selectOption({ index: 1 });
  await d.getByLabel('Что не так').selectOption({ index: 1 });
  await d.getByLabel('Когда выявлена').selectOption('AFTER_SHIPMENT');
  await d.getByRole('button', { name: 'Зарегистрировать', exact: true }).click();
  await d.waitFor({ state: 'hidden' });
  eq(
    'ошибка отбора зарегистрирована в вебе',
    (await ok('GET', `orders/${sale}/pick-errors`, M)).errors.length,
    1,
  );
  // ── пересчёт в вебе: одной пачки соли нет
  await page.goto(WEB + '/inventory/counts');
  await page.getByLabel('Склад').first().selectOption(W);
  await btn(/ведомость$/i)
    .first()
    .click();
  await page
    .getByLabel(/^Факт: /)
    .first()
    .waitFor();
  const f = await page.getByLabel(/^Факт: /).all();
  const now = await stock();
  for (const x of f) {
    const l = await x.getAttribute('aria-label');
    const [, name, c] = l.match(/^Факт: Товар (\S+), (.+)$/);
    await x.fill(String(now[`${name}@${c}`] - (name === 'SALT' ? 1 : 0)));
  }
  await btn(/^Записать/).click();
  await btn('Закрыть ведомость').click({ timeout: 15000 });
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Закрыть', exact: true })
    .last()
    .click();
  await page.getByText('Ведомость закрыта').first().waitFor();
  await shot('count');
  log('пересчёт закрыт в вебе, строк', f.length);
  // ── сверка
  const total = 130 - 11 - 9 - 5 - 5 - 10 - 1;
  const end = await stock();
  eq(
    'конечный остаток',
    Object.values(end).reduce((a, x) => a + x, 0),
    total,
  );
  const bad = await sql(
    `WITH m AS (
   SELECT product_id, to_cell_id cell, quantity q FROM inventory_movements WHERE tenant_id=$1 AND status='COMPLETED' AND type IN('INBOUND','TRANSFER')
   UNION ALL SELECT product_id, from_cell_id, -quantity FROM inventory_movements WHERE tenant_id=$1 AND status='COMPLETED' AND type IN('OUTBOUND','TRANSFER')
   UNION ALL SELECT product_id, to_cell_id, substring(notes from 'after=(\\d+)')::int-substring(notes from 'before=(\\d+)')::int FROM inventory_movements WHERE tenant_id=$1 AND type='ADJUSTMENT'),
  a AS (SELECT product_id,cell,sum(q)::int q FROM m GROUP BY 1,2), s AS (SELECT product_id,cell_id cell,sum(quantity)::int q FROM inventory_items WHERE tenant_id=$1 GROUP BY 1,2)
  SELECT * FROM a FULL JOIN s USING(product_id,cell) WHERE COALESCE(a.q,0)<>COALESCE(s.q,0)`,
    [T],
  );
  eq('расхождений журнала с остатком по ячейкам', bad.length, 0);
  const [bk] = await sql(
    `SELECT (SELECT sum(reserved_quantity)::int FROM inventory_items WHERE tenant_id=$1) reserved,(SELECT coalesce(sum(quantity),0)::int FROM order_reservations WHERE tenant_id=$1 AND NOT released) held,
  (SELECT count(*)::int FROM tasks WHERE tenant_id=$1 AND status IN('PENDING','ASSIGNED','IN_PROGRESS') AND type<>'REPLENISH') open,(SELECT count(*)::int FROM inventory_movements WHERE tenant_id=$1) moves,
  (SELECT count(*)::int FROM (SELECT product_id FROM tasks WHERE tenant_id=$1 AND type='REPLENISH' AND status IN('PENDING','ASSIGNED','IN_PROGRESS') GROUP BY 1 HAVING count(*)>1) x) dup`,
    [T],
  );
  eq(
    'резерв, незавершённые задания, двойные пополнения',
    [bk.reserved, bk.held, bk.open, bk.dup],
    [0, 0, 0, 0],
  );
  const rows = async (k) =>
    (await ok('GET', `analytics/reports/${k}?warehouseId=${W}&from=2020-01-01&to=2099-12-31`, M))
      .rows;
  const mv = await rows('movements');
  const sum = (r, i) => r.reduce((a, x) => a + Number(x[i]), 0);
  eq(
    'отчёты: приёмка и отгрузка равны движениям',
    [sum(await rows('receipts'), 6), sum(await rows('shipments'), 3)],
    [
      sum(
        mv.filter((r) => r[1] === 'Приход'),
        4,
      ),
      sum(
        mv.filter((r) => r[1] === 'Расход'),
        4,
      ),
    ],
  );
  await page.goto(WEB + '/analytics');
  await wait(2500);
  await shot('analytics');
  log('движений', bk.moves, 'операций терминала', ops, 'ошибки страниц', JSON.stringify(errs));
  log('остаток', JSON.stringify(end));
  await b.close();
  log('СМЕНА ПРОЙДЕНА');
})().catch(async (e) => {
  console.error('СТОП', e.message.slice(0, 900));
  await shot('fail').catch(() => {});
  process.exit(1);
});
