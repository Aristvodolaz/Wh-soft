import { CellMove, CellMoveKind } from './actual-stock';
import {
  addDays,
  cleanDemand,
  isReturn,
  LineError,
  parseDay,
  parseQuantity,
  splitLine,
} from './demand-history';

const HEADERS = {
  sku: ['sku', 'артикул'],
  cell: ['cell', 'ячейка'],
  day: ['date', 'дата'],
  kind: ['operation', 'операция'],
  qty: ['quantity', 'количество'],
  group: ['group', 'category', 'группа', 'категория'],
  warehouse: ['warehouse', 'склад'],
};
const KINDS = new Map<string, CellMoveKind>([
  ['остаток', 'stock'],
  ['отгрузка', 'sale'],
  ['приход', 'in'],
  ['пополнение', 'in'],
  ['возврат', 'in'],
  ['перемещение в ячейку', 'in'],
  ['перемещение из ячейки', 'out'],
  ['списание', 'out'],
]);

export const MIN_DAYS = 97;
export const GOOD_DAYS = 180;

export interface MoveRow extends Omit<CellMove, 'productId'> {
  sku: string;
  group?: string;
  warehouse?: string;
  /** Put back by a customer: adds to the stock and takes nothing from the sales. */
  returned?: true;
}

/** Export of cell stock and dated movements. Throws when the header is unusable; a bad line is reported and skipped. */
export function parseMovesCsv(
  text: string,
  today: string,
  maxAgeDays: number,
): { rows: MoveRow[]; errors: LineError[] } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const delimiter = [';', '\t', ','].find((d) => lines[0].includes(d)) ?? ',';
  const header = splitLine(lines[0], delimiter).map((h) => h.toLowerCase());
  const at = (key: keyof typeof HEADERS) => header.findIndex((h) => HEADERS[key].includes(h));
  const [sku, cell, day, kind, qty, group, warehouse] = [
    at('sku'),
    at('cell'),
    at('day'),
    at('kind'),
    at('qty'),
    at('group'),
    at('warehouse'),
  ];
  if ([sku, cell, day, kind, qty].some((i) => i < 0)) {
    throw new Error('Нужны столбцы: артикул, ячейка, дата, операция, количество');
  }
  const oldest = addDays(today, -maxAgeDays);
  const rows: MoveRow[] = [];
  const errors: LineError[] = [];
  lines.slice(1).forEach((raw, index) => {
    if (!raw.trim()) return;
    const cells = splitLine(raw, delimiter);
    const parsedDay = parseDay(cells[day] ?? '');
    const parsedQty = parseQuantity(cells[qty] ?? '');
    const operation = (cells[kind] ?? '').toLowerCase();
    const parsedKind = KINDS.get(operation);
    let message = '';
    if (!cells[sku]) message = 'Нет артикула';
    else if (!cells[cell]) message = 'Нет ячейки';
    else if (!parsedDay) message = `Неверная дата: ${(cells[day] ?? '').slice(0, 40)}`;
    else if (parsedDay > today) message = 'Дата в будущем';
    else if (parsedDay < oldest) message = `Старше ${maxAgeDays} дней`;
    else if (!parsedKind) {
      message = `Неизвестная операция: ${operation.slice(0, 40)}. Можно: ${[...KINDS.keys()].join(', ')}`;
    } else if (isReturn(cells[qty])) {
      message = 'Количество меньше нуля. Возврат запишите операцией «возврат» без минуса';
    } else if (parsedQty === null) {
      message = `Неверное количество: ${(cells[qty] ?? '').slice(0, 40)}`;
    }
    if (message) errors.push({ line: index + 2, message });
    else
      rows.push({
        sku: cells[sku],
        cell: cells[cell],
        day: parsedDay as string,
        kind: parsedKind as CellMoveKind,
        qty: parsedQty as number,
        ...(cells[group] ? { group: cells[group] } : {}),
        ...(cells[warehouse] ? { warehouse: cells[warehouse] } : {}),
        ...(operation === 'возврат' ? { returned: true as const } : {}),
      });
  });
  return { rows, errors };
}

/** Columns this kind of check does not read. They may hold names or prices, which an anonymised export must not have. */
export function extraColumns(text: string, moves: boolean): string[] {
  const line = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/, 1)[0];
  const delimiter = [';', '\t', ','].find((d) => line.includes(d)) ?? ',';
  const { cell, kind, ...sales } = HEADERS;
  const known = [...Object.values(sales), ...(moves ? [cell, kind] : [])].flat();
  return splitLine(line, delimiter).filter((h) => h && !known.includes(h.toLowerCase()));
}

/** Lines that repeat an earlier one letter for letter: quantities add up, so a file pasted twice doubles the sales. */
export function repeatedLines(text: string): string | null {
  const seen = new Map<string, number>();
  let count = 0;
  let example = '';
  text.split(/\r\n|\n|\r/).forEach((raw, index) => {
    const line = raw.trim();
    if (!line) return;
    const first = seen.get(line);
    if (first === undefined) seen.set(line, index + 1);
    else {
      count += 1;
      example ||= `строка ${index + 1} повторяет строку ${first}`;
    }
  });
  return count
    ? `Полностью одинаковых строк: ${count}, например ${example}. Количества таких строк складываются. Если данные вставлены дважды, удалите повтор.`
    : null;
}

/** Is the history long and dense enough for the check? Throws when not a single window fits. */
export function checkHistory(sales: Array<{ sku: string; day: string; qty: number }>): string[] {
  if (!sales.length) throw new Error('В файле нет ни одной верной строки с отгрузкой');
  const days = [...new Set(sales.map((r) => r.day))].sort();
  const [first, last] = [days[0], days[days.length - 1]];
  const length = (Date.parse(last) - Date.parse(first)) / 86_400_000 + 1;
  const period = `с ${first} по ${last}, это ${length} дн.`;
  if (length < MIN_DAYS) {
    throw new Error(
      `Истории мало: отгрузки ${period} Нужно не меньше ${MIN_DAYS}: 90 для расчёта и 7 для сравнения. Лучше ${GOOD_DAYS}.`,
    );
  }
  const notes = [`Товаров: ${new Set(sales.map((r) => r.sku)).size}. Отгрузки ${period}`];
  if (length < GOOD_DAYS) {
    notes.push(
      `Истории хватает на ${Math.floor((length - MIN_DAYS) / 7) + 1} окон проверки. За ${GOOD_DAYS} дней их было бы 12, и результат был бы надёжнее.`,
    );
  }
  const known = new Set(days);
  let gap = 0;
  let longest = 0;
  for (let day = first; day <= last; day = addDays(day, 1)) {
    gap = known.has(day) ? 0 : gap + 1;
    longest = Math.max(longest, gap);
  }
  if (longest > 3) {
    notes.push(
      `Есть ${longest} дн. подряд без единой отгрузки по всему складу. Если склад работал, выгрузка неполная.`,
    );
  }
  const { gapDays } = cleanDemand(sales.map((r) => ({ ...r, productId: r.sku })));
  if (gapDays.length) {
    notes.push(
      `Пропуски: ${gapDays.length} дн. без единой строки, хотя в этот день недели склад обычно отгружает, первый ${gapDays[0]}. Это не нулевой спрос: в расчёте такой день заменён обычным, а неделя сравнения с ним не проверяется. Если склад был закрыт, добавьте на этот день строку с количеством 0.`,
    );
  }
  const zero = sales.filter((r) => r.qty === 0).length;
  if (zero) notes.push(`Строк с нулевым спросом: ${zero}. Это дни без продаж, а не пропуски.`);
  return notes;
}
