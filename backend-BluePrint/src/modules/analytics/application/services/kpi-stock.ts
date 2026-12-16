/** One SKU is the sum of its quantities in every cell. Units are pieces. */
export interface StockRow {
  productId: string;
  quantity: number;
  minStock: number;
}

export interface SkuSummary {
  totalSkus: number;
  totalUnits: number;
  lowStockCount: number;
  outOfStockCount: number;
}

export function summarizeSkuStock(rows: StockRow[]): SkuSummary {
  const byProduct = new Map<string, { quantity: number; minStock: number }>();
  for (const row of rows) {
    const current = byProduct.get(row.productId) ?? { quantity: 0, minStock: row.minStock };
    current.quantity += row.quantity;
    current.minStock = Math.max(current.minStock, row.minStock);
    byProduct.set(row.productId, current);
  }
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let totalUnits = 0;
  for (const item of byProduct.values()) {
    totalUnits += item.quantity;
    if (item.quantity === 0) outOfStockCount += 1;
    else if (item.minStock > 0 && item.quantity <= item.minStock) lowStockCount += 1;
  }
  return { totalSkus: byProduct.size, totalUnits, lowStockCount, outOfStockCount };
}

/** Warehouse-local day. The report uses this window, not the database server's date. */
export function warehouseDay(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

export function dayBounds(day: string, timeZone: string): { start: Date; end: Date } {
  const start = zonedTime(day, timeZone);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

function zonedTime(day: string, timeZone: string): Date {
  const utcGuess = new Date(`${day}T00:00:00.000Z`);
  const offset = zoneOffsetMs(utcGuess, timeZone);
  return new Date(utcGuess.getTime() - offset);
}

function zoneOffsetMs(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const asUtc = Date.UTC(
    pick('year'),
    pick('month') - 1,
    pick('day'),
    pick('hour'),
    pick('minute'),
    pick('second'),
  );
  return asUtc - instant.getTime();
}
