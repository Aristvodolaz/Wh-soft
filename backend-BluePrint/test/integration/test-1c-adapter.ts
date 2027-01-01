/**
 * ТЕСТОВЫЙ адаптер 1С. Это не готовая интеграция: формат файла придуман для проверки обмена, с настоящей
 * базой 1С адаптер не соединялся. Он показывает, как внешняя система сопоставляет свои поля с API.
 *
 *   INTEGRATION_API_KEY=inv_... npx ts-node test/integration/test-1c-adapter.ts <файл.json> <https://сервер/api/v1/integration>
 *
 * Непринятые запросы пишутся в <файл.json>.errors.json. После исправления передайте этот файл вместо исходного.
 */
import { readFileSync, writeFileSync } from 'fs';
import { exchange, ExchangeRequest } from './exchange-client';

export interface Test1cFile {
  Номенклатура?: {
    Артикул: string;
    Наименование: string;
    Штрихкод?: string;
    ЕдиницаИзмерения?: string;
  }[];
  Документы?: {
    Номер: string;
    Вид: string;
    Склад: string;
    Контрагент?: string;
    Товары: { Артикул: string; Количество: number }[];
  }[];
  /** Только для сверки: обмен остатки из 1С не принимает. */
  Остатки?: { Артикул: string; Склад: string; Количество: number }[];
}

const UNITS: Record<string, string> = {
  шт: 'PIECE',
  упак: 'BOX',
  пал: 'PALLET',
  кг: 'KG',
  л: 'LITER',
  м: 'METER',
};
const KINDS: Record<string, string> = {
  РеализацияТоваровУслуг: 'OUTBOUND',
  ПоступлениеТоваровУслуг: 'INBOUND',
};
const BATCH = 500;

/** An unknown unit or document kind stops the file: a guess would put wrong quantities into stock. */
const known = (map: Record<string, string>, value: string, what: string) => {
  if (!Object.keys(map).includes(value)) throw new Error(`${what} «${value}» не сопоставлен`);
  return map[value];
};

export function toRequests(file: Test1cFile): ExchangeRequest[] {
  const goods = (file.Номенклатура ?? []).map((g) => ({
    sku: g.Артикул,
    name: g.Наименование,
    barcode: g.Штрихкод,
    unit: g.ЕдиницаИзмерения && known(UNITS, g.ЕдиницаИзмерения, 'Единица'),
  }));
  const requests: ExchangeRequest[] = [];
  for (let i = 0; i < goods.length; i += BATCH)
    requests.push({ method: 'PUT', path: 'products', body: { items: goods.slice(i, i + BATCH) } });
  for (const d of file.Документы ?? [])
    requests.push({
      method: 'POST',
      path: 'orders',
      body: {
        number: d.Номер,
        type: known(KINDS, d.Вид, 'Вид документа'),
        warehouse: d.Склад,
        customerName: d.Контрагент,
        items: d.Товары.map((t) => ({ sku: t.Артикул, quantity: t.Количество })),
      },
    });
  return requests;
}

async function main([path, url]: string[]): Promise<void> {
  const key = process.env.INTEGRATION_API_KEY;
  if (!path || !url || !key) throw new Error('нужны файл, адрес и переменная INTEGRATION_API_KEY');
  const data = JSON.parse(readFileSync(path, 'utf8'));
  const requests = Array.isArray(data) ? data.map((f) => f.request) : toRequests(data);
  const { sent, failed } = await exchange(requests, { url, key });
  console.log(`ТЕСТОВЫЙ адаптер 1С. Принято запросов: ${sent}, не принято: ${failed.length}`);
  if (!failed.length) return;
  // The file repeats the exchange, so it holds the same data as the source file: keep it as carefully.
  writeFileSync(`${path}.errors.json`, JSON.stringify(failed, null, 2));
  for (const f of failed) console.error(`${f.request.path}: ${f.status} ${f.code} ${f.message}`);
  process.exitCode = 1;
}

if (require.main === module)
  main(process.argv.slice(2)).catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
