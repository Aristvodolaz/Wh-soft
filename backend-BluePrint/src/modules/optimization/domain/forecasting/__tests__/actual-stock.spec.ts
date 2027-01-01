import { CellMove, CellMoveKind, CellStock } from '../actual-stock';
import { backtest } from '../backtest';
import { addDays } from '../demand-history';

const START = '2026-01-05';
const ORIGIN = addDays(START, 90);
const move = (n: number, kind: CellMoveKind, qty: number, cell = 'A'): CellMove => ({
  productId: 'p',
  cell,
  day: addDays(START, n),
  kind,
  qty,
});
/** 10 a day from cell A for 97 days, refilled every day but the last week, when it starts with 35. */
const usual = [
  move(0, 'stock', 35),
  ...Array.from({ length: 97 }, (_, n) => move(n, 'sale', 10)),
  ...Array.from({ length: 90 }, (_, n) => move(n, 'in', 10)),
];
const stock = (extra: CellMove[], base = usual) => new CellStock([...base, ...extra]);
const run = (moves: CellMove[]) =>
  backtest({
    own: [],
    loaded: moves.filter((m) => m.kind === 'sale'),
    products: new Map([['p', { sku: 'S' }]]),
    cells: moves,
  });

describe('CellStock', () => {
  it('does not count goods put in after the forecast: the question is when the cell empties by itself', () => {
    const plain = stock([move(91, 'in', 100)]).at('p', ORIGIN);
    expect(plain).toEqual({ stock: 35, sales: [10, 10, 10, 10, 10, 10, 10] });
  });

  it('gives no fact when goods left the cell without a sale before it was empty', () => {
    const early = stock([move(91, 'in', 100), move(92, 'out', 5)]);
    expect(early.at('p', ORIGIN)).toBeNull();
    expect(early.stats).toMatchObject({ interrupted: 1, used: 0 });
    // On the fifth day the first 35 units are gone already.
    expect(stock([move(91, 'in', 100), move(94, 'out', 5)]).at('p', ORIGIN)).not.toBeNull();
  });

  it('takes the cell the product is shipped from, and does not check an empty or an unknown one', () => {
    const other = [move(0, 'stock', 900, 'B'), move(5, 'sale', 1, 'B')];
    expect(stock([...other, move(91, 'in', 100)]).at('p', ORIGIN)?.stock).toBe(35);
    const empty = stock([move(89, 'out', 35), move(90, 'in', 100)]);
    expect(empty.at('p', ORIGIN)).toBeNull();
    expect(empty.stats.empty).toBe(1);
    const unknown = stock([], usual.slice(1));
    expect(unknown.at('p', ORIGIN)).toBeNull();
    expect(unknown.stats.unknown).toBe(1);
  });

  it('a count replaces the calculated stock, and movements that take more than there was are not used', () => {
    const counted = stock([move(90, 'stock', 30), move(91, 'in', 100)]);
    expect(counted.at('p', ORIGIN)?.stock).toBe(30);
    expect(counted.stats.corrections).toBe(1);
    const broken = stock([move(50, 'sale', 500)]);
    expect(broken.at('p', ORIGIN)).toBeNull();
    expect(broken.stats).toMatchObject({ broken: 1, unknown: 1 });
  });
});

it('keeps apart products and cells whose codes hold the separator', () => {
  const odd = usual.map((m) => ({ ...m, productId: 'x|y' }));
  const cells = new CellStock([
    ...odd,
    { ...move(91, 'in', 100), productId: 'x|y' },
    { ...move(0, 'stock', 0, 'y|A'), productId: 'x' },
  ]);
  expect(cells.at('x|y', ORIGIN)?.stock).toBe(35);
  expect(cells.hadStockout('x|y', ORIGIN, 7)).toBe(false);
  expect(cells.hadStockout('x', ORIGIN, 7)).toBe(true);
});

describe('CellStock on a large warehouse', () => {
  it('keeps only the days something happened, and still knows the quiet ones', () => {
    // 60 000 cells with one count a year ago: a record per day would be 22 million.
    const moves = Array.from({ length: 60_000 }, (_, i) => ({
      ...move(-365, 'stock', i % 2),
      productId: `p${i}`,
    }));
    const before = process.memoryUsage().heapUsed;
    const cells = new CellStock(moves);
    expect(process.memoryUsage().heapUsed - before).toBeLessThan(200 * 1024 * 1024);
    expect(cells.hadStockout('p0', ORIGIN, 7)).toBe(true);
    expect(cells.hadStockout('p1', ORIGIN, 7)).toBe(false);
  });

  it('checks a cell with goods rather than one emptied by a move, as the live forecast does', () => {
    const moved = [move(80, 'out', 35), ...usual.filter((m) => m.day < addDays(START, 81))];
    const cells = stock([move(0, 'stock', 50, 'B'), move(85, 'sale', 7, 'B')], moved);
    expect(cells.at('p', ORIGIN)?.stock).toBe(43);
  });
});

describe('backtest on the real stock', () => {
  it('compares the time to zero once per window, with the stock of that morning', async () => {
    const { actualStock, total } = await run([...usual, move(91, 'in', 100)]);
    expect(actualStock).toMatchObject({ used: 1, stockoutWeeks: 0 });
    expect(total).toMatchObject({ cases: 1, depleted: 1, censored: 0 });
    expect(total.methods.mean28.depletionError).toBe(0); // 3.5 days both
  });

  it('does not take days without goods for days without demand', async () => {
    // 35 units on Monday morning, all sold in four days, then nothing to sell.
    const sold = usual.filter((m) => !(m.kind === 'sale' && m.day > addDays(START, 92)));
    const week = await run([
      ...sold,
      move(93, 'sale', 5),
      // The warehouse goes on working, so the silence of p is not a gap in the data.
      ...[94, 95, 96].map((n) => ({ ...move(n, 'sale', 1), productId: 'q' })),
    ]);
    expect(week.actualStock).toMatchObject({ used: 1, stockoutWeeks: 1 });
    expect(week.total).toMatchObject({ depleted: 1, zeroDemand: 0 });
    // The fact is the end of the fourth day (4), the forecast its middle (3.5): days are the finest step here.
    expect(week.total.methods.model).toMatchObject({ depletionError: 0.125, wapeWeek: null });
  });

  it('says that the stock is assumed when only sales are known', async () => {
    const loaded = usual.filter((m) => m.kind === 'sale');
    expect((await backtest({ own: [], loaded, products: new Map() })).actualStock).toBeNull();
  });
});
