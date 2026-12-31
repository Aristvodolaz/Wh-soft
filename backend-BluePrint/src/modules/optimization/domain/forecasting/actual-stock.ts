import { addDays, DemandPoint } from './demand-history';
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

interface Cell {
  /** Stock in the morning. No entry: unknown. */
  start: Map<string, number>;
  days: Map<string, Record<CellMoveKind, number>>;
}

const DAYS = 7;

export class CellStock {
  private readonly products = new Map<string, Cell[]>();
  private readonly stockouts = new Map<string, Set<string>>();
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

  /** `last`: the last day of the history; a cell without movements keeps its stock until then. */
  constructor(moves: CellMove[], last: string) {
    const cells = new Map<string, Cell>();
    for (const move of moves) {
      const key = `${move.productId}|${move.cell}`;
      let cell = cells.get(key);
      if (!cell) {
        cell = { start: new Map(), days: new Map() };
        cells.set(key, cell);
        this.products.set(move.productId, [...(this.products.get(move.productId) ?? []), cell]);
      }
      const day = cell.days.get(move.day) ?? { stock: NaN, sale: 0, in: 0, out: 0 };
      // Several lots of one cell are counted in several lines.
      day[move.kind] = (day[move.kind] || 0) + move.qty;
      cell.days.set(move.day, day);
    }
    for (const cell of cells.values()) this.replay(cell, last);
    for (const [productId, list] of this.products) this.findStockouts(productId, list);
  }

  private replay({ start, days }: Cell, last: string): void {
    let stock = NaN;
    let broken = false;
    for (let day = [...days.keys()].sort()[0]; day <= last; day = addDays(day, 1)) {
      const moved = days.get(day);
      if (moved && !Number.isNaN(moved.stock)) {
        if (!Number.isNaN(stock) && stock !== moved.stock) {
          this.stats.corrections += 1;
          // The missing units left unrecorded: for the windows before this day it is not a sale.
          const before = days.get(addDays(day, -1)) ?? { stock: NaN, sale: 0, in: 0, out: 0 };
          before.out += Math.max(0, stock - moved.stock);
          days.set(addDays(day, -1), before);
        }
        stock = moved.stock;
      }
      if (Number.isNaN(stock)) continue;
      start.set(day, stock);
      if (moved) stock += moved.in - moved.sale - moved.out;
      if (stock < 0) {
        start.delete(day);
        stock = NaN;
        broken = true;
      }
    }
    if (broken) this.stats.broken += 1;
  }

  private findStockouts(productId: string, cells: Cell[]): void {
    const found = new Set<string>();
    for (const day of cells[0].start.keys()) {
      const none = cells.every((cell) => {
        const moved = cell.days.get(day);
        return cell.start.get(day) === 0 && !moved?.in && !moved?.sale;
      });
      if (none) found.add(day);
    }
    this.stockouts.set(productId, found);
  }

  /** Days in [from, from + n) on which the product was nowhere in the known cells. */
  hadStockout(productId: string, from: string, n: number): boolean {
    const days = this.stockouts.get(productId);
    return (
      !!days?.size && Array.from({ length: n }, (_, i) => addDays(from, i)).some((d) => days.has(d))
    );
  }

  /**
   * The cell the product was mostly shipped from in the 90 days before, as in the live forecast: its stock in the
   * morning of `origin` and the sales from it in the next days. Units put in later are not added to the stock: the
   * forecast answers when the cell empties if nobody refills it, and refilling only lets the sales go on.
   */
  at(productId: string, origin: string): { stock: number; sales: number[] } | null {
    const from = addDays(origin, -90);
    let best: Cell | null = null;
    let most = 0;
    for (const cell of this.products.get(productId) ?? []) {
      let sold = 0;
      for (const [day, moved] of cell.days) if (day >= from && day < origin) sold += moved.sale;
      if (sold > most) [best, most] = [cell, sold];
    }
    const stock = best?.start.get(origin);
    const week = Array.from({ length: DAYS }, (_, i) => addDays(origin, i));
    if (!best || stock === undefined || week.some((day) => !best.start.has(day))) {
      this.stats.unknown += 1;
      return null;
    }
    if (stock === 0) {
      this.stats.empty += 1;
      return null;
    }
    const sales = week.map((day) => best.days.get(day)?.sale ?? 0);
    const lasted = Math.ceil(timeToDepletion(stock, sales) ?? DAYS);
    if (week.slice(0, lasted).some((day) => best.days.get(day)?.out)) {
      this.stats.interrupted += 1;
      return null;
    }
    this.stats.used += 1;
    return { stock, sales };
  }
}
