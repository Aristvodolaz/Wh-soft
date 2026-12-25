export interface DemandRow {
  line: number;
  sku: string;
  day: string;
  qty: number;
}

export interface DemandPoint {
  productId: string;
  day: string;
  qty: number;
}

export interface LineError {
  line: number;
  message: string;
}

const HEADERS: Record<'sku' | 'day' | 'qty', string[]> = {
  sku: ['sku', 'артикул'],
  day: ['date', 'дата'],
  qty: ['quantity', 'количество'],
};
const DAY_MS = 86_400_000;

function splitLine(line: string, delimiter: string): string[] {
  const cells: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else quoted = !quoted;
    } else if (ch === delimiter && !quoted) {
      cells.push(cell.trim());
      cell = '';
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

/** YYYY-MM-DD or DD.MM.YYYY; null when the date does not exist in the calendar. */
function parseDay(raw: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const local = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(raw);
  const day = iso ? raw : local ? `${local[3]}-${local[2]}-${local[1]}` : null;
  if (!day) return null;
  const time = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === day ? day : null;
}

function parseQuantity(raw: string): number | null {
  const text = raw.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  return /^\d{1,11}(\.\d+)?$/.test(text) ? Number(text) : null;
}

/** Excel in Russian saves CSV as windows-1251; everything else is UTF-8. */
export function decodeCsv(buffer: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder('windows-1251').decode(buffer);
  }
}

/** Throws when the header is unusable; a bad line is reported and skipped. */
export function parseDemandCsv(
  text: string,
  today: string,
): { rows: DemandRow[]; errors: LineError[] } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const delimiter = [';', '\t', ','].find((d) => lines[0].includes(d)) ?? ',';
  const header = splitLine(lines[0], delimiter).map((h) => h.toLowerCase());
  const column = (key: keyof typeof HEADERS) => header.findIndex((h) => HEADERS[key].includes(h));
  const [sku, day, qty] = [column('sku'), column('day'), column('qty')];
  if (sku < 0 || day < 0 || qty < 0) {
    throw new Error('Нужны столбцы: артикул, дата, количество (или sku, date, quantity)');
  }
  const oldest = new Date(Date.parse(today) - 365 * DAY_MS).toISOString().slice(0, 10);
  const rows: DemandRow[] = [];
  const errors: LineError[] = [];
  lines.slice(1).forEach((raw, index) => {
    if (!raw.trim()) return;
    const line = index + 2;
    const cells = splitLine(raw, delimiter);
    const parsedDay = parseDay(cells[day] ?? '');
    const parsedQty = parseQuantity(cells[qty] ?? '');
    let message = '';
    if (!cells[sku]) message = 'Нет артикула';
    else if (!parsedDay) message = `Неверная дата: ${(cells[day] ?? '').slice(0, 40)}`;
    else if (parsedDay > today) message = 'Дата в будущем';
    else if (parsedDay < oldest) message = 'Старше 365 дней';
    else if (parsedQty === null)
      message = `Неверное количество: ${(cells[qty] ?? '').slice(0, 40)}`;
    if (message) errors.push({ line, message });
    else rows.push({ line, sku: cells[sku], day: parsedDay as string, qty: parsedQty as number });
  });
  return { rows, errors };
}

export interface Outlier extends DemandPoint {
  replacedBy: number;
}

export interface CleanedDemand {
  points: DemandPoint[];
  outliers: Outlier[];
  /** Days on which the whole warehouse has no records although that weekday normally does. */
  gapDays: string[];
}

const MIN_POINTS = 8;

function quantile(sorted: number[], q: number): number {
  const at = (sorted.length - 1) * q;
  const low = Math.floor(at);
  return sorted[low] + (sorted[Math.ceil(at)] - sorted[low]) * (at - low);
}
const median = (values: number[]) =>
  quantile(
    [...values].sort((a, b) => a - b),
    0.5,
  );
const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Cleans loaded demand before the forecast.
 * - Outlier: above Q3 + 3·IQR, 3 × median AND 3 × the median of the same weekday, so a regular weekly
 *   peak stays. It is lowered to that limit, not removed.
 * - Gap: filled per product with the median of the same weekday. A single product without a record on a
 *   day others have is a real zero, and a weekday that is usually empty is a day off.
 * `until`: first day the system recorded itself; days between the end of the file and it are gaps too.
 */
export function cleanDemand(
  points: DemandPoint[],
  otherDays: Iterable<string> = [],
  until?: string,
): CleanedDemand {
  const byProduct = new Map<string, Map<string, number>>();
  for (const p of points) {
    const days = byProduct.get(p.productId) ?? new Map<string, number>();
    days.set(p.day, p.qty);
    byProduct.set(p.productId, days);
  }

  const outliers: Outlier[] = [];
  for (const [productId, days] of byProduct) {
    const sold = [...days].filter(([, qty]) => qty > 0);
    if (sold.length < MIN_POINTS) continue;
    const sorted = sold.map(([, qty]) => qty).sort((a, b) => a - b);
    const q3 = quantile(sorted, 0.75);
    const base = Math.max(q3 + 3 * (q3 - quantile(sorted, 0.25)), 3 * quantile(sorted, 0.5));
    for (const [day, qty] of sold) {
      if (qty <= base) continue;
      const same = sold.filter(([d]) => d !== day && weekday(d) === weekday(day)).map(([, q]) => q);
      const limit = round(same.length >= 2 ? Math.max(base, 3 * median(same)) : base);
      if (qty > limit) outliers.push({ productId, day, qty, replacedBy: limit });
    }
  }
  for (const o of outliers) byProduct.get(o.productId)!.set(o.day, o.replacedBy);

  const loaded = [...new Set(points.map((p) => p.day))].sort();
  const observed = new Set([...loaded, ...otherDays]);
  const week = Array.from({ length: 7 }, () => ({ seen: [] as string[], missing: [] as string[] }));
  if (loaded.length > 0) {
    const end = Date.parse(loaded[loaded.length - 1]);
    const last = until ? Math.max(end, Date.parse(until) - DAY_MS) : end;
    for (let t = Date.parse(loaded[0]); t <= last; t += DAY_MS) {
      const day = new Date(t).toISOString().slice(0, 10);
      week[weekday(day)][observed.has(day) ? 'seen' : 'missing'].push(day);
    }
  }
  const gapDays: string[] = [];
  for (const { seen, missing } of week) {
    if (missing.length === 0 || seen.length <= missing.length) continue;
    gapDays.push(...missing);
    for (const days of byProduct.values()) {
      const usual = round(median(seen.map((day) => days.get(day) ?? 0)));
      if (usual > 0) for (const day of missing) days.set(day, usual);
    }
  }

  return {
    points: [...byProduct].flatMap(([productId, days]) =>
      [...days].map(([day, qty]) => ({ productId, day, qty })),
    ),
    outliers,
    gapDays: gapDays.sort(),
  };
}
