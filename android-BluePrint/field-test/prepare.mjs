// Готовит задания и этикетки для docs/business-plan/ANDROID_FIELD_TESTS.md на ПРОБНОЙ организации.
// Всё создаётся через обычный API. Каждый запуск делает новый склад, прежние данные не трогает.
//   Переменные FIELD_API_URL, FIELD_TENANT, FIELD_CONFIRM (код организации ещё раз), FIELD_ADMIN_EMAIL, FIELD_ADMIN_PASSWORD,
//   FIELD_APK (файл приложения) и ANDROID_HOME или FIELD_AAPT2 (чем прочитать его версию), затем node prepare.mjs
//   node prepare.mjs check — только проверить организацию, APK и сервер, ничего не создавать
//   те же переменные, node prepare.mjs report <код склада> — что получилось на сервере, для сверки после проверки
// Результат: out/<код склада>/labels.html (печать этикеток) и card.txt (вход работников, список заданий).
import { randomInt, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { doubts, readApk, readSources } from './preflight.mjs';

const { FIELD_API_URL: url, FIELD_TENANT: tenant, FIELD_ADMIN_EMAIL: email, FIELD_ADMIN_PASSWORD: password } = process.env;
if (!url || !tenant || !email || !password) throw new Error('Задайте FIELD_API_URL, FIELD_TENANT, FIELD_ADMIN_EMAIL и FIELD_ADMIN_PASSWORD');
// The script creates workers with known PINs and fictitious stock: never in a working organisation.
if (!/(^|-)(test|demo)(-|$)/.test(tenant)) throw new Error('В коде пробной организации должно быть отдельное слово «test» или «demo», например field-test');
if (process.env.FIELD_CONFIRM !== tenant) throw new Error('Подтвердите, что организация пробная: FIELD_CONFIRM должен совпадать с FIELD_TENANT');

let token = '';
async function call(method, path, body, refusal) {
  const res = await fetch(`${url}/${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (refusal ? res.status === refusal : res.ok) return refusal ? json.message : json.data;
  throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(json.message ?? json)}`);
}
const post = (path, body) => call('POST', path, body ?? {});
async function all(path) {
  const items = [];
  let cursor = null;
  do {
    const page = await call('GET', `${path}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}
token = (await post('auth/login', { email, password, tenantSlug: tenant })).accessToken;

if (process.argv[2] === 'report') {
  const warehouse = (await all('warehouses?')).find((w) => w.code === process.argv[3]);
  if (!warehouse) throw new Error('Склад с таким кодом не найден');
  console.log('Задания');
  for (const t of await all(`tasks?warehouseId=${warehouse.id}`)) console.log(`  ${t.status}\t${t.type}\t${t.quantity ?? ''}\t${t.title}`);
  const sku = new Map((await all('inventory/products?')).map((p) => [p.id, p.sku]));
  console.log('Движения');
  for (const m of await all(`inventory/movements?warehouseId=${warehouse.id}`))
    console.log(`  ${m.createdAt}\t${m.type}\t${m.quantity}\t${sku.get(m.productId)}\t${m.performerName ?? ''}`);
  console.log('Остатки');
  for (const i of await all(`inventory?warehouseId=${warehouse.id}`)) console.log(`  ${i.product?.sku}\t${i.cell?.code ?? 'без ячейки'}\t${i.quantity}`);
  process.exit(0);
}

// ── Ничего не создаём, пока есть сомнения ─────────────────────────────────────
const apk = readApk(process.env.FIELD_APK);
const sources = readSources();
const found = doubts({
  email,
  sources,
  apk,
  release: (await call('GET', 'sync/pull?limit=1')).release,
  capabilities: await call('GET', 'organization/capabilities'),
  warehouses: await all('warehouses?'),
  users: await all('users?includeInactive=true'),
});
if (found.length) {
  console.error(`Подготовка остановлена, ничего не создано:\n${found.map((d) => `  - ${d}`).join('\n')}`);
  process.exit(1);
}
console.log(`Проверено: организация «${tenant}» пробная, сервер ${sources.release}, APK ${apk.versionName} (${apk.versionCode})${apk.debug ? ', отладочная сборка' : ''}`);
if (process.argv[2] === 'check') process.exit(0);
if (process.argv[2]) throw new Error(`Неизвестная команда: ${process.argv[2]}`);

const run = Date.now().toString(36).toUpperCase().slice(-6);
const code = `FT-${run}`;
const ean13 = (n) => {
  const d = `2${String(n).padStart(11, '0')}`; // prefix 2: codes for use inside a company
  const sum = [...d].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0);
  return d + ((10 - (sum % 10)) % 10);
};

// ── Склад, товары, работники ──────────────────────────────────────────────────
const warehouse = await post('warehouses', { name: `Полевая проверка ${run}`, code });
const at = `warehouses/${warehouse.id}`;
const cells = {};
for (const [zone, type, codes] of [
  ['ПРИЁМКА', 'RECEIVING', [`${run}-P1`]],
  ['ХРАНЕНИЕ', 'STORAGE', [1, 2, 3, 4, 5, 6].map((n) => `${run}-S${n}`)],
]) {
  const { id: zoneId } = await post(`${at}/zones`, { name: zone, code: type, type });
  await post(`${at}/cells/bulk`, { zoneId, cells: codes.map((c) => ({ code: c, barcode: c })) });
}
for (const zone of await call('GET', `${at}/zones`))
  for (const c of await call('GET', `${at}/zones/${zone.id}/cells`)) cells[c.code.split('-')[1]] = c;

const base = randomInt(1, 1e9) * 10;
const products = [];
for (let n = 0; n < 8; n++) {
  const barcode = ean13(base + n);
  const sku = `${run}-${n + 1}`;
  const name = n === 5 ? 'Чужой товар' : n === 6 ? 'Коробка 60×40×40' : n === 7 ? 'Тяжёлый ящик' : `Товар ${n + 1}`;
  const size = n === 7 ? [80, 80, 80, 700] : [60, 40, 40, 12];
  const { id } = await post('inventory/products', {
    sku, name, barcode, weight: size[3],
    attributes: { dimensions: { length: size[0], width: size[1], height: size[2] } },
  });
  products.push({ id, sku, name, barcode });
}
const [first, , , , , alien, box, heavy] = products;

const pins = [0, 1].map(() => String(randomInt(1000, 10000)));
const workers = [];
for (const [i, pin] of pins.entries()) {
  const login = `rabotnik${i + 1}-${run.toLowerCase()}@field.test`;
  const { id } = await post('employees', {
    email: login, password: `${randomUUID()}Aa1`, pin, firstName: `Работник ${i + 1}`, lastName: run, role: 'WORKER', warehouseId: warehouse.id,
  });
  await call('PUT', `employees/${id}/warehouse-access`, { warehouseIds: [warehouse.id] });
  workers.push({ id, login, pin });
}

// ── Заказы ────────────────────────────────────────────────────────────────────
async function order(type, name, lines) {
  const { id, items } = await post('orders', {
    warehouseId: warehouse.id, type, orderNumber: `${name}-${run}`,
    items: lines.map(([p, requestedQuantity]) => ({ productId: p.id, requestedQuantity })),
  });
  await post(`orders/${id}/confirm`);
  return { id, items: items ?? (await call('GET', `orders/${id}`)).items };
}
/** Goods already on the shelf before the test. */
const stock = await order('INBOUND', 'ZAPAS', [[first, 60], [box, 60], [heavy, 5]]);
for (const [line, cell] of [[first, 'S4'], [box, 'S5'], [heavy, 'S6']].map(([p, c]) => [stock.items.find((i) => i.productId === p.id), c])) {
  const receipt = await post(`orders/${stock.id}/items/${line.id}/receive`, {
    commandId: randomUUID(), warehouseId: warehouse.id, actualQuantity: line.requestedQuantity,
  });
  await post(`orders/${stock.id}/items/${line.id}/place`, {
    warehouseId: warehouse.id, inventoryItemId: receipt.inventoryItemId, cellId: cells[cell].id,
  });
}
await order('INBOUND', 'PRIEMKA', products.slice(0, 5).map((p) => [p, 5]));
const manual = (type, title, more) => post('tasks', { warehouseId: warehouse.id, type, title, ...more });
const shelf = { productId: first.id, fromCellId: cells.S4.id };
await manual('TRANSFER', 'Перемещение S4 → S1', { ...shelf, toCellId: cells.S1.id, quantity: 5 });
await manual('REPLENISH', 'Пополнение S4 → S2', { ...shelf, toCellId: cells.S2.id, quantity: 5 });
await manual('COUNT', 'Пересчёт ячейки S4', shelf);
// The second worker's own list: an offline shift, two tasks an hour, and a task to cancel from the panel.
const SHIFT = 16;
for (let n = 1; n <= SHIFT; n++)
  await manual('TRANSFER', `Смена ${String(n).padStart(2, '0')}: S4 → S3`, { ...shelf, toCellId: cells.S3.id, quantity: 1, assignedTo: workers[1].id });
await manual('TRANSFER', 'Отменить в панели: S4 → S3', { ...shelf, toCellId: cells.S3.id, quantity: 1, assignedTo: workers[1].id });
const outbound = await order('OUTBOUND', 'OTBOR', [[first, 10]]);
await manual('PACK', `Упаковка OTBOR-${run}`, { orderId: outbound.id, quantity: 10 });

// ── Погрузка: два заказа по маршруту уже отобраны ─────────────────────────────
async function picked(name, product, quantity) {
  const { id } = await order('OUTBOUND', name, [[product, quantity]]);
  await post(`orders/${id}/start-picking`);
  await post(`orders/${id}/picks`, { commandId: randomUUID(), barcode: product.barcode, quantity });
  return id;
}
const near = await picked('BLIZKO', box, 6);
const far = await picked('DALEKO', box, 6);
const spoiled = await picked('SHEMA', box, 2);
const overload = await picked('TYAZHELO', heavy, 3);
const body = { width: 210, height: 205, maxPayloadKg: 1500 };
const vehicle = await post('optimization/vehicles', { name: `Проверка ${run}`, length: 300, ...body });
const loading = `optimization/warehouses/${warehouse.id}/loading/tasks`;
const load = await post(loading, {
  vehicleId: vehicle.id, orders: [{ orderId: near, stop: 1 }, { orderId: far, stop: 2 }], acceptWarnings: true, assignedTo: workers[0].id,
});
const broken = await post(loading, {
  vehicleId: vehicle.id, orders: [{ orderId: spoiled, stop: 1 }], acceptWarnings: true, assignedTo: workers[0].id,
});
const steps = load.scheme.steps;
if (steps.slice(0, 6).some((s) => !s.order.startsWith('DALEKO'))) throw new Error('Дальняя точка должна грузиться первой');
const refused = await call('POST', loading, { vehicleId: vehicle.id, orders: [{ orderId: overload, stop: 1 }], acceptWarnings: true }, 422);
await post(`orders/${overload}/cancel`); // its shipping task would distract the worker

// ── Этикетки и карточка ───────────────────────────────────────────────────────
const web = createRequire(new URL('../../web-BluePrint/package.json', import.meta.url));
const JsBarcode = web('jsbarcode');
const QRCode = web('qrcode');
const bars = (value, options) => {
  const out = {};
  JsBarcode(out, value, options);
  const data = out.encodings.map((e) => e.data).join('');
  const rects = [...data.matchAll(/1+/g)].map((m) => `<rect x="${m.index}" width="${m[0].length}" height="50"/>`).join('');
  return `<svg viewBox="-10 0 ${data.length + 20} 50" style="width:${((data.length + 20) * 0.33).toFixed(1)}mm;height:20mm" preserveAspectRatio="none">${rects}</svg>`;
};
const FNC1 = '\u00cf';
const expiry = `${(new Date().getFullYear() + 1) % 100}1231`;
const gs1 = [`01${first.barcode.padStart(14, '0')}`, `17${expiry}`, `10LOT-${run}`, `21SN-${run}`];
const label = (title, picture, text) => `<section><b>${title}</b><br>${picture}<br>${text}</section>`;
const html = [
  label('А. Нужный товар, EAN-13', bars(first.barcode, { format: 'EAN13', flat: true }), `${first.name}, ${first.barcode}`),
  label('Б. Ячейка приёмки, Code 128', bars(cells.P1.code, { format: 'CODE128' }), cells.P1.code),
  label('В. Ячейка приёмки, QR', await QRCode.toString(cells.P1.code, { type: 'svg', width: 110 }), cells.P1.code),
  label('Г. GS1-128', bars(gs1.slice(0, 3).join('') + FNC1 + gs1[3], { format: 'CODE128', ean128: true }), gs1.map((p) => `(${p.slice(0, 2)})${p.slice(2)}`).join('')),
  label('Е. Чужой товар, EAN-13', bars(alien.barcode, { format: 'EAN13', flat: true }), `${alien.name}, ${alien.barcode}`),
  ...products.filter((p) => p !== first && p !== alien).map((p) => label('Товар', bars(p.barcode, { format: 'EAN13', flat: true }), `${p.name}, ${p.barcode}`)),
  ...Object.values(cells).filter((c) => c !== cells.P1).map((c) => label('Ячейка', bars(c.code, { format: 'CODE128' }), c.code)),
];
const dir = new URL(`./out/${code}/`, import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL('labels.html', dir), `<!doctype html><meta charset="utf-8"><title>Этикетки ${code}</title>
<style>body{font:12px sans-serif}section{display:inline-block;width:88mm;margin:3mm;padding:3mm;border:1px dashed #999;break-inside:avoid}</style>
<p>Печатайте в масштабе 100 %. Этикетку Д (GS1 DataMatrix) сделайте в программе этикеток с теми же данными, что на Г.</p>${html.join('\n')}`);
writeFileSync(new URL('card.txt', dir), `Пробный склад ${code}, организация ${tenant}
Адрес сервера: ${url}

APK: ${apk.versionName} (${apk.versionCode})${apk.debug ? ', отладочная сборка' : ''}, SHA-256 ${apk.sha256}
Версия сервера: ${sources.release}

Работник 1: ${workers[0].login}, PIN ${pins[0]}
Работник 2: ${workers[1].login}, PIN ${pins[1]}

Задания:
  Приёмка PRIEMKA-${run}: пять строк по 5 шт., ячейка ${cells.P1.code}. После приёмки появится размещение.
  Перемещение: ${first.name}, ${cells.S4.code} → ${cells.S1.code}, 5 шт.
  Пополнение: ${first.name}, ${cells.S4.code} → ${cells.S2.code}, 5 шт.
  Пересчёт: ${first.name}, ячейка ${cells.S4.code}. Без права на корректировку сервер должен отказать.
  Отбор OTBOR-${run}: ${first.name}, 10 шт. из ${cells.S4.code}. Затем упаковка и отгрузка.
  Погрузка: машина «${vehicle.name}», ${steps.length} мест, первыми идут места заказа DALEKO-${run}. Назначена работнику 1.
  Смена без связи: ${SHIFT} перемещений «Смена 01…${SHIFT}» по 1 шт., назначены работнику 2.
  Отмена на сервере: «Отменить в панели», назначено работнику 2.
  Повреждённая схема: погрузка заказа SHEMA-${run}, назначена работнику 1. Перед проверкой 17 испортите схему
  на пробном сервере от имени владельца базы:
    SET app.system = 'on';
    UPDATE tasks SET metadata = jsonb_set(metadata, '{loadingPlan}', '"damaged"'), updated_at = now() WHERE id = '${broken.taskId}';

Недопустимая схема (заказ TYAZHELO-${run} в ту же машину) сервером отклонена, задания нет:
  ${refused}

Сверка после проверки: node prepare.mjs report ${code}
`);
console.log(`Готово: склад ${code}. Этикетки и карточка: android-BluePrint/field-test/out/${code}/`);
