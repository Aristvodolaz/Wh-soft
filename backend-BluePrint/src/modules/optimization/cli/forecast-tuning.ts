import { backtest, BacktestReport } from '../domain/forecasting/backtest';
import { fitHoltWinters, forecast } from '../domain/forecasting/holt-winters';
import { rng, syntheticDemand } from '../domain/forecasting/synthetic-demand';

/**
 * The experiment with rare sales, off in the live forecast (docs/business-plan/FORECAST_ACCURACY_REPORT.md). Run by a developer:
 *   npm run forecast:tuning                       settings on the tuning seeds, and behaviour when the demand changes
 *   npm run forecast:tuning -- --control 9101 9110   the live forecast and the hybrid on seeds not looked at before
 */
const TUNING = [101, 102, 103, 104, 105];
const SHIFTS = [1.5, 2, 2.5, 3, 4, Infinity];
const out = (text: string) => process.stdout.write(`${text}\n`);
const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
const pct = (v: number) => (v * 100).toFixed(1);

type Cell = { group: string; n: number; error: number };
/** One entry per product: products, not windows, are independent. */
async function errors(
  seeds: number[],
  rareShift?: number,
): Promise<{ before: Cell[]; after: Cell[]; report: BacktestReport[] }> {
  const report: BacktestReport[] = [];
  for (const seed of seeds) {
    const rows = syntheticDemand(seed);
    report.push(
      await backtest({
        own: [],
        loaded: rows.map((r) => ({ productId: r.sku, day: r.day, qty: r.qty })),
        products: new Map(rows.map((r) => [r.sku, { sku: r.sku, group: r.group }])),
        rareShift,
      }),
    );
  }
  const cells = (method: 'model' | 'hybrid') =>
    report.flatMap((r) =>
      r.skus.map((s) => ({
        group: s.group,
        n: s.depleted,
        error: (s.methods[method].depletionError ?? 0) * s.depleted,
      })),
    );
  return { before: cells('model'), after: cells('hybrid'), report };
}
const total = (cells: Cell[]) =>
  cells.reduce((s, c) => s + c.error, 0) / cells.reduce((s, c) => s + c.n, 0);

async function control(seeds: number[]): Promise<void> {
  const { before, after, report } = await errors(seeds);
  const random = rng(1);
  for (const group of ['', ...new Set(before.map((s) => s.group))]) {
    const pick = (cells: Cell[]) => cells.filter((c) => !group || c.group === group);
    const [b, a] = [pick(before), pick(after)];
    if (!b.some((c) => c.n)) continue;
    const draws = Array.from({ length: 2000 }, () => {
      const at = b.map(() => Math.floor(random() * b.length));
      return total(at.map((i) => a[i])) - total(at.map((i) => b[i]));
    }).sort((x, y) => x - y);
    out(
      `${group || 'Все'}: до ${pct(total(b))}, после ${pct(total(a))}, разница ${pct(total(a) - total(b))} [${pct(draws[50])}; ${pct(draws[1949])}]`,
    );
  }
  const sum = (key: 'depleted' | 'censored' | 'cases' | 'zeroDemand' | 'urgent') =>
    report.reduce((s, r) => s + r.total[key], 0);
  out(
    `Опустела ${sum('depleted')}, не опустела ${sum('censored')}, пар ${sum('cases')}, без продаж ${sum('zeroDemand')}, за 36 ч опустела ${sum('urgent')}`,
  );
  for (const name of ['model', 'hybrid'] as const) {
    const avg = (get: (r: BacktestReport) => number | null) =>
      pct(mean(report.map((r) => get(r) ?? 0)));
    const model = (key: keyof BacktestReport['total']['methods']['model']) =>
      avg((r) => r.total.methods[name][key]);
    const count = (key: 'tasks' | 'missed') =>
      report.reduce((s, r) => s + (r.total.methods[name][key] ?? 0), 0);
    out(
      `${name}: медиана ${model('depletionErrorMedian')}, до 11,4 % ${model('withinTarget')}, верно «дольше 7» ${model('censoredAgreed')}, спрос за неделю ${model('wapeWeek')}, раньше/позже ${model('early')}/${model('late')}; заданий ${count('tasks')}, опустела без задания ${count('missed')}; 7 дней ${avg((r) => r.total.methods.mean7.depletionError)}, 28 дней ${avg((r) => r.total.methods.mean28.depletionError)}, SBA ${avg((r) => r.total.methods.sba.depletionError)}, TSB ${avg((r) => r.total.methods.tsb.depletionError)}`,
    );
  }
}

/** Demand that changes `age` days before the forecast: how far the forecast is from the new daily rate. */
function changes(): void {
  const random = rng(777);
  const rare = (chance: number, size: number) => () =>
    random() < chance ? 1 + Math.floor(random() * (2 * size - 1)) : 0;
  const daily = (qty: number) => () => Math.round(qty * (0.7 + 0.6 * random()));
  const none = () => 0;
  const kinds: Array<[string, () => number, () => number, number]> = [
    ['редкий → каждый день', rare(0.13, 5), daily(10), 10],
    ['редкий → чаще', rare(0.13, 3), rare(0.5, 3), 1.5],
    ['редкий → крупнее', rare(0.25, 3), rare(0.25, 15), 3.75],
    ['каждый день → остановка', daily(10), none, 0],
    ['редкий → остановка', rare(0.3, 3), none, 0],
    ['каждый день → редкий', daily(10), rare(0.2, 3), 0.6],
  ];
  out(
    '\nСреднее отклонение прогноза от нового расхода, шт. в день: прежний | ' + SHIFTS.join(' | '),
  );
  for (const [name, old, now, rate] of kinds) {
    for (const age of [3, 7, 14, 21, 28, 40, 55]) {
      const settings = [0, ...SHIFTS];
      const far = settings.map(() => [] as number[]);
      for (let i = 0; i < 100; i += 1) {
        const y = Array.from({ length: 90 }, (_, t) => (t < 90 - age ? old() : now()));
        settings.forEach((rareShift, j) =>
          far[j].push(Math.abs(mean(forecast(fitHoltWinters(y, { rareShift }), 7)) - rate)),
        );
      }
      out(`${name}, ${age} дн.: ${far.map((f) => mean(f).toFixed(2)).join(' | ')}`);
    }
  }
}

async function main(argv: string[]): Promise<void> {
  if (argv[0] === '--control') {
    const [from, to] = [Number(argv[1]), Number(argv[2])];
    if (!(from <= to)) throw new Error('--control <первый seed> <последний seed>');
    await control(Array.from({ length: to - from + 1 }, (_, i) => from + i));
    return;
  }
  for (const rareShift of [0, ...SHIFTS]) {
    const { after } = await errors(TUNING, rareShift);
    out(
      `порог ${rareShift}: все ${pct(total(after))}, редкий ${pct(total(after.filter((s) => s.group === 'Редкий спрос')))}`,
    );
  }
  changes();
}

main(process.argv.slice(2)).catch((error: Error) => {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
});
