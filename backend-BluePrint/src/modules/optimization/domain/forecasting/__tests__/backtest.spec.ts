import { backtest, BacktestCase, METHODS } from '../backtest';
import { addDays, DemandPoint } from '../demand-history';
import { syntheticDemand } from '../synthetic-demand';

const START = '2026-01-05';
const points = (qty: number[], productId = 'p'): DemandPoint[] =>
  qty.map((q, i) => ({ productId, day: addDays(START, i), qty: q }));
const run = (loaded: DemandPoint[], extra = {}) =>
  backtest({ own: [], loaded, products: new Map([['p', { sku: 'S', group: 'G' }]]), ...extra });
const flat = (n: number, qty = 10) => Array<number>(n).fill(qty);

describe('backtest', () => {
  it('trains on 90 days, checks the next 7 and moves the window back by a week', async () => {
    const { windows } = await run(points(flat(104)));
    expect(windows).toEqual([
      { trainFrom: START, testFrom: addDays(START, 90), testTo: addDays(START, 96) },
      { trainFrom: addDays(START, 7), testFrom: addDays(START, 97), testTo: addDays(START, 103) },
    ]);
    expect((await run(points(flat(96)))).windows).toEqual([]);
    expect((await run(points(flat(150)), { maxWindows: 3 })).windows).toHaveLength(3);
    expect((await run([])).products).toBe(0);
  });

  it('counts the error of the time to zero as |forecast − fact| / fact', async () => {
    // Stock for 2, 4 and 6 days (20, 40, 60); sales twice as fast empty it in 1, 2 and 3 days: 100 % each.
    const { total } = await run(points([...flat(90), ...flat(7, 20)]));
    expect(total).toMatchObject({ cases: 1, depleted: 3, censored: 0, zeroDemand: 0 });
    expect(total.methods.mean28.depletionError).toBe(1);
    expect(total.methods.model.depletionError).toBeCloseTo(1, 2);
    expect(total.methods.mean28).toMatchObject({ withinTarget: 0, wapeWeek: 0.5, wapeDay: 0.5 });
  });

  it('counts cells emptied within 36 hours without a refill task and tasks for cells that lasted, for every method', async () => {
    // 20, 40 and 60 units; 30 a day empties the first in 16 hours, but the steady history promised two days.
    const { total } = await run(points([...flat(90), ...flat(7, 30)]));
    expect(total.urgent).toBe(2);
    expect(total.methods.model).toMatchObject({ tasks: 0, missed: 2 });
    expect(total.methods.hybrid).toMatchObject({ tasks: 0, missed: 2 });
    expect(total.methods.mean28).toMatchObject({ tasks: 0, missed: 2, extra: 0 });
    expect(total.methods.tsb).toMatchObject({ tasks: 0, missed: 2, extra: 0 });

    // 20 units at 10 a day: the history jumps between 0 and 20, so caution asks for a task; then nothing is sold.
    const idle = await run(
      points([...Array.from({ length: 90 }, (_, i) => (i % 2) * 20), ...flat(7, 0)]),
    );
    for (const { tasks, missed, extra } of Object.values(idle.total.methods)) {
      expect(missed).toBe(0);
      expect(extra).toBe(tasks);
    }
    expect(idle.total.methods.mean28.extra).toBeGreaterThan(0);
  });

  it('keeps cases without a fact out of the error: no sales, and a cell that lasted longer', async () => {
    const none = (await run(points([...flat(90), ...flat(6, 0), 0]))).total;
    expect(none).toMatchObject({ cases: 1, zeroDemand: 1, depleted: 0, censored: 3 });
    expect(none.methods.model).toMatchObject({ depletionError: null, wapeWeek: null });
    expect(none.methods.model.censoredAgreed).toBe(0); // the forecast said 2, 4 and 6 days

    const slow = (await run(points([...flat(90), ...flat(7, 5)]))).total;
    expect(slow).toMatchObject({ zeroDemand: 0, depleted: 1, censored: 2 }); // 35 sold: only 20 ran out
    expect(slow.methods.mean28.depletionError).toBe(0.5);
  });

  it('does not let the checked week change the forecast', async () => {
    // Same total and same first day of the checked week, a spike in the middle: a leak would move the forecast.
    const noisy = Array.from({ length: 90 }, (_, i) => 8 + ((i * 5) % 7));
    const wape = async (week: number[]) =>
      (await run(points([...noisy, ...week]))).total.methods.model.wapeWeek;
    expect(await wape([10, 0, 0, 990, 0, 0, 0])).toBe(await wape([10, 990, 0, 0, 0, 0, 0]));
  });

  it('gives every method the same forecast whatever the checked week brings', async () => {
    const noisy = Array.from({ length: 90 }, (_, i) => 8 + ((i * 5) % 7)); // about 77 a week
    const answers = async (week: number[]) => {
      const cases: BacktestCase[] = [];
      const { total } = await run(points([...noisy, ...week]), {
        onCase: (c: BacktestCase) => cases.push(c),
      });
      const sold = week.reduce((a, b) => a + b, 0);
      return {
        cases: cases.map(({ stock, expected }) => ({ stock, expected })),
        // More is sold than any method promised, so the error gives the promise back.
        promised: METHODS.map((m) => Math.round(sold * (1 - total.methods[m].wapeWeek!))),
      };
    };
    const usual = await answers([20, 20, 20, 20, 20, 20, 20]);
    expect(usual.cases).toHaveLength(3);
    expect(await answers([300, 0, 0, 0, 0, 0, 0])).toEqual(usual);
    expect(await answers([0, 0, 0, 0, 0, 0, 500])).toEqual(usual);
  });

  it('does not check a week with a gap in the data, and keeps a week of real zeros', async () => {
    const day = (n: number) => addDays(START, n);
    const sales = points(flat(104));
    const gap = await run(sales.filter((p) => p.day !== day(99)));
    expect(gap).toMatchObject({ gapWindows: 1, total: { cases: 1, zeroDemand: 0 } });
    const zero = await run(sales.map((p) => (p.day === day(99) ? { ...p, qty: 0 } : p)));
    expect(zero).toMatchObject({ gapWindows: 0, total: { cases: 2 } });
  });

  it('keeps the newest weeks for one independent check', async () => {
    const sales = points(flat(132));
    const from = async (extra: object) => (await run(sales, extra)).windows.map((w) => w.testFrom);
    const all = await from({});
    expect(all).toHaveLength(6);
    expect(await from({ skipWindows: 4 })).toEqual(all.slice(0, 2));
    expect(await from({ maxWindows: 4 })).toEqual(all.slice(2));
    // A gap in the kept weeks does not pull a week of the other part in.
    const holed = sales.filter((p) => p.day !== addDays(START, 128));
    const kept = await run(holed, { maxWindows: 4 });
    expect(kept.windows.map((w) => w.testFrom)).toEqual(all.slice(2, 5));
  });

  it('reports products without enough history separately', async () => {
    const report = await run([...points(flat(97)), ...points([...flat(92, 0), ...flat(5)], 'new')]);
    expect(report).toMatchObject({ products: 2, insufficientProducts: 1, insufficientShare: 0.5 });
    expect(report.skus.find((s) => s.sku === 'new')).toMatchObject({ cases: 0, insufficient: 1 });
    expect(report.groups.map((g) => g.group)).toEqual(['Продаётся редко', 'G']);
  });

  it('gives the same invented data for the same seed, and there the forecast beats plain averages', async () => {
    const rows = syntheticDemand(7, 80, 120);
    expect(syntheticDemand(7, 80, 120)).toEqual(rows);
    expect(syntheticDemand(8, 80, 120)).not.toEqual(rows);
    const { total, groups } = await backtest({
      own: [],
      loaded: rows.map((r) => ({ productId: r.sku, day: r.day, qty: r.qty })),
      products: new Map(rows.map((r) => [r.sku, { sku: r.sku, group: r.group }])),
    });
    const { model, mean7, mean28 } = total.methods;
    expect(model.wapeWeek!).toBeLessThan(Math.min(mean7.wapeWeek!, mean28.wapeWeek!));
    expect(model.depletionError!).toBeLessThan(
      Math.min(mean7.depletionError!, mean28.depletionError!),
    );
    const closed = groups.find((g) => g.group === 'Без продаж в выходные')!.methods;
    expect(closed.model.depletionError!).toBeLessThan(closed.mean28.depletionError! / 2);
  });
});
