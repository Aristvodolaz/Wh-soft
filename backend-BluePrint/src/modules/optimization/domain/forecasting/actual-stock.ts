import { DemandPoint } from './demand-history';
import { timeToDepletion } from './holt-winters';

/**
 * stock — units in the cell in the morning of the day; sale — shipped to a customer; in — put into the cell
 * (receipt, refill, return, move from another cell); out — left it without a sale (move away, write-off).
 * shortcut: a day is the finest step, so a cell emptied in the middle of a day counts as emptied at its end, up to one
 * day late; take the hour of the movements when real data shows that this matters.
 */
export type CellMoveKind = 'stock' | 'sale' | 'in' | 'out';

export interface CellMove extends DemandPoint {
  cell: string;
  kind: CellMoveKind;
}

export interface ActualStock {
  /** Windows by what became of them; only `used` ones give an error of the time to zero (or a censored case). */
  used: number;
  /** The cell was already empty in the morning of the forecast. */
  empty: number;
  /** Goods left the cell without a sale before it was empty, so the day it would have emptied is unknown. */
  interrupted: number;
  /** No sales from a cell with a known stock. */
  unknown: number;
  /** Checked weeks with a day without goods: no sales then is not "no demand", so the week has no demand error. */
  stockoutWeeks: number;
  /** Forecasts whose 90 days had such days. They are zeros for the forecast and lower it. */
  stockoutTraining: number;
  /** Counts that did not match the movements. */
  corrections: number;
  /** Cells whose movements took more than there was. */
  broken: number;
}

/** A day on which something happened in a cell. The quiet days between are not kept: a year of them fills the memory. */
interface CellDay {
  day: number;
  /** Units in the morning and in the evening; NaN: unknown. */
  start: number;
  end: number;
  /** Counted in the morning; NaN: no count. */
  stock: number;
  sale: number;
  in: number;
  out: number;
  /** Units missing at the count in the morning: they left before it without a record. */
  lost: number;
}

const DAYS = 7;
const dayNumber = (day: string) => Date.parse(day) / 86_400_000;

/** Index of the first entry on `day` or later. */
function firstFrom(cell: CellDay[], day: number): number {
  let [low, high] = [0, cell.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (cell[middle].day < day) low = middle + 1;
    else high = middle;
  }
  return low;
}

function morning(cell: CellDay[], day: number): number {
  const at = firstFrom(cell, day);
  if (cell[at]?.day === day) return cell[at].start;
  return at > 0 ? cell[at - 1].end : NaN;
}

export class CellStock {
  private readonly products = new Map<string, CellDay[][]>();
  /** Periods [from, to) without the product, by product. */
  private readonly stockouts = new Map<string, Array<[number, number]>>();
  readonly stats: ActualStock = {
    used: 0,
    empty: 0,
    interrupted: 0,
    unknown: 0,
    stockoutWeeks: 0,
    stockoutTraining: 0,
    corrections: 0,
    broken: 0,
  };

  constructor(moves: CellMove[]) {
    const byProduct = new Map<string, Map<string, Map<number, CellDay>>>();
    for (const move of moves) {
      const cells = byProduct.get(move.productId) ?? new Map<string, Map<number, CellDay>>();
      byProduct.set(move.productId, cells);
      const cell = cells.get(move.cell) ?? new Map<number, CellDay>();
      cells.set(move.cell, cell);
      const day = dayNumber(move.day);
      const entry = cell.get(day) ?? {
        day,
        start: NaN,
        end: NaN,
        stock: NaN,
        sale: 0,
        in: 0,
        out: 0,
        lost: 0,
      };
      // Several lots of one cell are counted in several lines.
      entry[move.kind] = (entry[move.kind] || 0) + move.qty;
      cell.set(day, entry);
    }
    for (const [productId, cells] of byProduct) {
      const list = [...cells.values()].map((days) =>
        [...days.values()].sort((a, b) => a.day - b.day),
      );
      for (const cell of list) this.replay(cell);
      this.products.set(productId, list);
      this.findStockouts(productId, list);
    }
  }

  private replay(cell: CellDay[]): void {
    let stock = NaN;
    let broken = false;
    for (const day of cell) {
      if (!Number.isNaN(day.stock)) {
        if (!Number.isNaN(stock) && stock !== day.stock) {
          this.stats.corrections += 1;
          day.lost = Math.max(0, stock - day.stock);
        }
        stock = day.stock;
      }
      day.start = stock;
      stock += day.in - day.sale - day.out;
      if (stock < 0) {
        day.start = NaN;
        stock = NaN;
        broken = true;
      }
      day.end = stock;
    }
    if (broken) this.stats.broken += 1;
  }

  private findStockouts(productId: string, cells: CellDay[][]): void {
    const found: Array<[number, number]> = [];
    const days = [...new Set(cells.flatMap((cell) => cell.map((d) => d.day)))].sort(
      (a, b) => a - b,
    );
    const next = cells.map(() => 0);
    days.forEach((day, i) => {
      let [today, later] = [true, true];
      cells.forEach((cell, c) => {
        const moved = cell[next[c]]?.day === day ? cell[next[c]] : null;
        if (moved) next[c] += 1;
        const evening = next[c] > 0 ? cell[next[c] - 1].end : NaN;
        if (moved ? moved.start !== 0 || moved.in || moved.sale : evening !== 0) today = false;
        if (evening !== 0) later = false;
      });
      if (today) found.push([day, day + 1]);
      if (later && days[i + 1] !== day + 1) found.push([day + 1, days[i + 1] ?? Infinity]);
    });
    if (found.length) this.stockouts.set(productId, found);
  }

  /** Days in [from, from + n) on which the product was nowhere in the known cells. */
  hadStockout(productId: string, from: string, n: number): boolean {
    const first = dayNumber(from);
    return !!this.stockouts.get(productId)?.some(([a, b]) => a < first + n && b > first);
  }

  /**
   * The pick cell chosen as in the live forecast: one with goods, or emptied by sales and not by a move; of those
   * the one most was shipped from in 90 days, then the fullest. Unlike there, reservations and expiry dates of the
   * past are not known, a write-off counts as a move, and a cell nothing was shipped from is not checked.
   * Returns its stock in the morning of `origin` and the sales from it in the next days. Units put in later are not
   * added: the forecast answers when the cell empties if nobody refills it, and refilling only lets the sales go on.
   */
  at(productId: string, origin: string): { stock: number; sales: number[] } | null {
    const first = dayNumber(origin);
    const [best] = (this.products.get(productId) ?? [])
      .map((cell) => {
        let [sold, lastSale, lastOut] = [0, -Infinity, -Infinity];
        for (let i = firstFrom(cell, first - 90); i < cell.length && cell[i].day < first; i += 1) {
          sold += cell[i].sale;
          if (cell[i].sale) lastSale = cell[i].day;
          if (cell[i].out) lastOut = cell[i].day;
        }
        const stock = morning(cell, first);
        return { cell, sold, stock, active: Number(stock > 0 || lastSale > lastOut) };
      })
      .sort((a, b) => b.active - a.active || b.sold - a.sold || (b.stock || 0) - (a.stock || 0));
    const from = best ? firstFrom(best.cell, first) : 0;
    const week = best?.cell.slice(from).filter((d) => d.day <= first + DAYS) ?? [];
    const inWeek = week.filter((d) => d.day < first + DAYS);
    if (!best?.sold || Number.isNaN(best.stock) || inWeek.some((d) => Number.isNaN(d.start))) {
      this.stats.unknown += 1;
      return null;
    }
    if (best.stock === 0) {
      this.stats.empty += 1;
      return null;
    }
    const sales = new Array<number>(DAYS).fill(0);
    for (const d of inWeek) sales[d.day - first] = d.sale;
    const lasted = first + Math.ceil(timeToDepletion(best.stock, sales) ?? DAYS);
    // Units missed by a count in the morning left the day before.
    if (
      week.some((d) => (d.out && d.day < lasted) || (d.lost && d.day > first && d.day <= lasted))
    ) {
      this.stats.interrupted += 1;
      return null;
    }
    this.stats.used += 1;
    return { stock: best.stock, sales };
  }
}
