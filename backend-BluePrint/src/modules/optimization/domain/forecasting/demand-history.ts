import { buildDailySeries, observedPeriod } from './holt-winters';

export interface DemandRow {
  line: number;
  sku: string;
  day: string;
  qty: number;
  /** Optional product group and warehouse; only the accuracy check uses them. */
  group?: string;
  warehouse?: string;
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

/** Also the way the accuracy check tells returns from mistakes. */
export const RETURN_MESSAGE =
  'Количество меньше нуля. Это возврат: продажу он не отменяет, строка пропущена';

const HEADERS: Record<'sku' | 'day' | 'qty' | 'group' | 'warehouse', string[]> = {
  sku: ['sku', 'артикул'],
  day: ['date', 'дата'],
  qty: ['quantity', 'количество'],
  group: ['group', 'category', 'группа', 'категория'],
  warehouse: ['warehouse', 'склад'],
};
const DAY_MS = 86_400_000;

export const addDays = (day: string, n: number): string =>
  new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);

export function splitLine(line: string, delimiter: string): string[] {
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
export function parseDay(raw: string): string | null {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  const local = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(raw);
  const day = iso ? raw : local ? `${local[3]}-${local[2]}-${local[1]}` : null;
  if (!day) return null;
  const time = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === day ? day : null;
}

export function parseQuantity(raw: string): number | null {
  const text = raw.replace(/[\s\u00a0\u202f]/g, '').replace(',', '.');
  return /^\d{1,11}(\.\d+)?$/.test(text) ? Number(text) : null;
}

export const isReturn = (raw = ''): boolean =>
  /^[-−]/.test(raw) && !!parseQuantity(raw.slice(1).trim());

/** Excel in Russian saves CSV as windows-1251 and "Unicode text" as UTF-16; everything else is UTF-8. */
export function decodeCsv(buffer: Uint8Array): string {
  if (buffer[0] === 0xff && buffer[1] === 0xfe) return new TextDecoder('utf-16le').decode(buffer);
  // Zero bytes: UTF-16 without its mark, or not a text at all.
  if (buffer.subarray(0, 1000).includes(0)) {
    throw new Error(
      'Файл не читается. Сохраните его в Excel как «CSV UTF-8 (разделители — запятые)»',
    );
  }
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
  maxAgeDays = 365,
): { rows: DemandRow[]; errors: LineError[] } {
  const lines = text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/);
  const delimiter = [';', '\t', ','].find((d) => lines[0].includes(d)) ?? ',';
  const header = splitLine(lines[0], delimiter).map((h) => h.toLowerCase());
  const column = (key: keyof typeof HEADERS) => header.findIndex((h) => HEADERS[key].includes(h));
  const [sku, day, qty] = [column('sku'), column('day'), column('qty')];
  if (sku < 0 || day < 0 || qty < 0) {
    throw new Error('Нужны столбцы: артикул, дата, количество (или sku, date, quantity)');
  }
  const [group, warehouse] = [column('group'), column('warehouse')];
  const oldest = addDays(today, -maxAgeDays);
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
    else if (parsedDay < oldest) message = `Старше ${maxAgeDays} дней`;
    else if (isReturn(cells[qty])) message = RETURN_MESSAGE;
    else if (parsedQty === null)
      message = `Неверное количество: ${(cells[qty] ?? '').slice(0, 40)}`;
    if (message) errors.push({ line, message });
    else
      rows.push({
        line,
        sku: cells[sku],
        day: parsedDay as string,
        qty: parsedQty as number,
        ...(cells[group] ? { group: cells[group] } : {}),
        ...(cells[warehouse] ? { warehouse: cells[warehouse] } : {}),
      });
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
/** Kept: the search for outliers asks for the same few hundred days again and again, and parsing was most of its time. */
const weekdays = new Map<string, number>();
function weekday(day: string): number {
  let n = weekdays.get(day);
  if (n === undefined) weekdays.set(day, (n = new Date(`${day}T00:00:00Z`).getUTCDay()));
  return n;
}
const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Outlier: above Q3 + 3·IQR, 3 × median AND 3 × the median of the same weekday, so a regular weekly
 * peak stays. It is lowered to that limit, not removed.
 */
function trimOutliers(points: DemandPoint[]): { points: DemandPoint[]; outliers: Outlier[] } {
  const byProduct = new Map<string, DemandPoint[]>();
  for (const p of points) {
    if (p.qty <= 0) continue;
    const sold = byProduct.get(p.productId);
    if (sold) sold.push(p);
    else byProduct.set(p.productId, [p]);
  }
  const outliers = new Map<DemandPoint, Outlier>();
  for (const sold of byProduct.values()) {
    if (sold.length < MIN_POINTS) continue;
    const sorted = sold.map((p) => p.qty).sort((a, b) => a - b);
    const q3 = quantile(sorted, 0.75);
    const base = Math.max(q3 + 3 * (q3 - quantile(sorted, 0.25)), 3 * quantile(sorted, 0.5));
    for (const p of sold) {
      if (p.qty <= base) continue;
      const same = sold.filter((o) => o !== p && weekday(o.day) === weekday(p.day));
      const limit = round(
        same.length >= 2 ? Math.max(base, 3 * median(same.map((o) => o.qty))) : base,
      );
      if (p.qty > limit) outliers.set(p, { ...p, replacedBy: limit });
    }
  }
  return {
    points: points.map((p) => {
      const outlier = outliers.get(p);
      return outlier ? { ...p, qty: outlier.replacedBy } : p;
    }),
    outliers: [...outliers.values()],
  };
}

/**
 * Gap: filled per product with the median of the same weekday. A single product without a record on a
 * day others have is a real zero, and a weekday that is usually empty is a day off.
 * `until`: first day the system recorded itself; days between the end of the file and it are gaps too.
 */
function fillGaps(
  points: DemandPoint[],
  otherDays: Iterable<string> = [],
  until?: string,
): { points: DemandPoint[]; gapDays: string[] } {
  if (points.length === 0) return { points, gapDays: [] };
  const byProduct = new Map<string, Map<string, number>>();
  for (const p of points) {
    const days = byProduct.get(p.productId) ?? new Map<string, number>();
    days.set(p.day, p.qty);
    byProduct.set(p.productId, days);
  }
  const loaded = [...new Set(points.map((p) => p.day))].sort();
  const observed = new Set([...loaded, ...otherDays]);
  const week = Array.from({ length: 7 }, () => ({ seen: [] as string[], missing: [] as string[] }));
  const end = loaded[loaded.length - 1];
  const last = until && addDays(until, -1) > end ? addDays(until, -1) : end;
  for (let day = loaded[0]; day <= last; day = addDays(day, 1)) {
    week[weekday(day)][observed.has(day) ? 'seen' : 'missing'].push(day);
  }
  const filled = [...points];
  const gapDays: string[] = [];
  for (const { seen, missing } of week) {
    if (missing.length === 0 || seen.length <= missing.length) continue;
    gapDays.push(...missing);
    for (const [productId, days] of byProduct) {
      const usual = round(median(seen.map((day) => days.get(day) ?? 0)));
      if (usual > 0) for (const day of missing) filled.push({ productId, day, qty: usual });
    }
  }
  return { points: filled, gapDays: gapDays.sort() };
}

/** Cleaning of a loaded file, as the user sees it in the import report. `otherDays` are known from elsewhere: no gaps. */
export function cleanDemand(
  points: DemandPoint[],
  otherDays: Iterable<string> = [],
  until?: string,
): CleanedDemand {
  const { points: trimmed, outliers } = trimOutliers(points);
  return { ...fillGaps(trimmed, otherDays, until), outliers };
}

/** Loaded history and own shipments of the same product and day: own shipments win. */
export function mergeDemand(own: DemandPoint[], loaded: DemandPoint[]): DemandPoint[] {
  if (own.length === 0 || loaded.length === 0) return own.length ? own : loaded;
  const known = new Set(own.map((p) => `${p.productId}|${p.day}`));
  return [...own, ...loaded.filter((p) => !known.has(`${p.productId}|${p.day}`))];
}

export interface TrainingDemand {
  /** Cleaned daily demand of a product, oldest first. Every series has the same length. */
  series: (productId: string) => number[];
  days: number;
  /** Days between the end of the series and `today` for which nothing is known. */
  idle: number;
}

/**
 * What a forecast made in the morning of `today` may know: nothing of `today` or later is read, neither by
 * the series nor by the cleaning. The accuracy check calls the same function with a day in the past.
 */
export function trainingDemand(
  own: DemandPoint[],
  loaded: DemandPoint[],
  today: string,
  windowDays: number,
): TrainingDemand {
  const oldest = addDays(today, -windowDays);
  const known = (p: DemandPoint) => p.day < today && p.day >= oldest;
  const shipped = own.filter(known);
  const ownDays = [...new Set(shipped.map((p) => p.day))].sort();
  const filled = fillGaps(loaded.filter(known), ownDays, ownDays[0]).points;
  const { points } = trimOutliers(mergeDemand(shipped, filled));
  const period = observedPeriod([...new Set(points.map((p) => p.day))], today, shipped.length > 0);
  const byProduct = new Map<string, DemandPoint[]>();
  for (const p of points) {
    const list = byProduct.get(p.productId);
    if (list) list.push(p);
    else byProduct.set(p.productId, [p]);
  }
  const days = Math.min(windowDays, period.length);
  return {
    series: (productId) => buildDailySeries(byProduct.get(productId) ?? [], period.end, days),
    days,
    idle: period.idle,
  };
}

/** Below this the forecast is still made, but nothing is promised about its accuracy. */
export function enoughHistory(series: number[]): boolean {
  return series.length >= 28 && series.filter((qty) => qty > 0).length >= MIN_POINTS;
}
