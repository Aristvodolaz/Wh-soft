/**
 * Сверка документов и остатков 1С с «Инвентум». Только читает: достаточно ключа «только чтение».
 * Формат файла тот же, что у ТЕСТОВОГО адаптера 1С, и так же придуман: с настоящей 1С сверка не проводилась.
 *
 *   INTEGRATION_API_KEY=inv_... npx ts-node test/integration/reconcile.ts <файл.json> <https://сервер/api/v1/integration>
 *
 * Код завершения 1: есть строки, которые должен разобрать человек.
 */
import { readFileSync } from 'fs';
import { Test1cFile, toRequests } from './test-1c-adapter';

export interface ReconcileRow {
  документ: string;
  артикул: string;
  в1С: number;
  заказано: number;
  /** Отгружено по реализации, принято по поступлению. */
  исполнено: number;
  статус: string;
  итог: string;
}
interface Line {
  sku: string;
  requested: number;
  shipped: number;
  received: number;
}
type StockLine = { sku: string; warehouse: string; quantity: number };

/** Разбирает человек: остальное либо совпало, либо ещё исполняется на складе. */
const BAD = ['нет в Инвентуме', 'состав отличается', 'отменён', 'недостача', 'остаток отличается'];
export const needsPerson = (row: ReconcileRow) => BAD.some((bad) => row.итог.startsWith(bad));

const up = (code: string) => code.trim().toUpperCase();

export async function reconcile(
  file: Test1cFile,
  { url, key }: { url: string; key: string },
): Promise<ReconcileRow[]> {
  const get = async (path: string) => {
    const res = await fetch(`${url}/${path}`, { headers: { 'X-API-Key': key } });
    const answer = (await res.json()) as { data?: never; message?: string };
    if (!res.ok && res.status !== 404) throw new Error(`${path}: ${res.status} ${answer.message}`);
    return res.ok ? answer.data : null;
  };
  const rows: ReconcileRow[] = [];
  for (const { body } of toRequests({ Документы: file.Документы })) {
    const number = String(body.number);
    const asked = new Map<string, number>();
    for (const i of body.items as { sku: string; quantity: number }[])
      asked.set(up(i.sku), (asked.get(up(i.sku)) ?? 0) + i.quantity);
    const order = (await get(`orders/${encodeURIComponent(number)}`)) as {
      status: string;
      items: Line[];
    } | null;
    const lines = order?.items ?? [];
    for (const sku of new Set([...asked.keys(), ...lines.map((l) => l.sku)])) {
      const sum = (field: 'requested' | 'shipped' | 'received') =>
        lines.filter((l) => l.sku === sku).reduce((n, l) => n + Number(l[field]), 0);
      const row = {
        документ: number,
        артикул: sku,
        в1С: asked.get(sku) ?? 0,
        заказано: sum('requested'),
        исполнено: sum(body.type === 'INBOUND' ? 'received' : 'shipped'),
        статус: order?.status ?? '—',
      };
      rows.push({ ...row, итог: verdict(row) });
    }
  }
  if (!file.Остатки) return rows;

  const stock = new Map<string, number>();
  for (let after = ''; ; ) {
    const page = (await get(`stock?limit=1000&after=${encodeURIComponent(after)}`)) as unknown as {
      items: StockLine[];
      next: string | null;
    };
    for (const s of page.items) stock.set(`${s.sku}|${s.warehouse}`, s.quantity);
    if (!page.next) break;
    after = page.next;
  }
  for (const s of file.Остатки) {
    // Товара без остатка в ответе нет: это ноль.
    const ours = stock.get(`${up(s.Артикул)}|${up(s.Склад)}`) ?? 0;
    rows.push({
      ...{ документ: `остаток ${s.Склад}`, артикул: up(s.Артикул), в1С: s.Количество },
      ...{ заказано: 0, исполнено: ours, статус: '—' },
      итог: ours === s.Количество ? 'совпадает' : `остаток отличается на ${ours - s.Количество}`,
    });
  }
  return rows;
}

function verdict(row: Omit<ReconcileRow, 'итог'>): string {
  if (row.статус === '—') return 'нет в Инвентуме';
  if (row.заказано !== row.в1С) return 'состав отличается';
  if (['CANCELLED', 'RETURNED'].includes(row.статус)) return 'отменён или возвращён';
  if (!['SHIPPED', 'DELIVERED'].includes(row.статус)) return 'исполняется';
  return row.исполнено === row.в1С ? 'совпадает' : `недостача ${row.в1С - row.исполнено}`;
}

async function main([path, url]: string[]): Promise<void> {
  const key = process.env.INTEGRATION_API_KEY;
  if (!path || !url || !key) throw new Error('нужны файл, адрес и переменная INTEGRATION_API_KEY');
  const rows = await reconcile(JSON.parse(readFileSync(path, 'utf8')), { url, key });
  console.table(rows);
  const bad = rows.filter(needsPerson).length;
  console.log(`Строк: ${rows.length}, разобрать человеку: ${bad}`);
  if (bad) process.exitCode = 1;
}

if (require.main === module)
  main(process.argv.slice(2)).catch((err: Error) => {
    console.error(err.message);
    process.exit(1);
  });
