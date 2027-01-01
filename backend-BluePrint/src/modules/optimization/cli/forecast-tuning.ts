import { backtest, BacktestCase, BacktestReport, METHODS } from '../domain/forecasting/backtest';
import { leastRelativeError } from '../domain/forecasting/demand-paths';
import { fitHoltWinters, forecast, timeToDepletion } from '../domain/forecasting/holt-winters';
import {
  DemandLaw,
  rng,
  SYNTHETIC_START,
  syntheticDemand,
} from '../domain/forecasting/synthetic-demand';

/**
 * The experiment with rare sales, off in the live forecast (docs/business-plan/FORECAST_ACCURACY_REPORT.md). Run by a developer:
 *   npm run forecast:tuning                       settings on the tuning seeds, and behaviour when the demand changes
 *   npm run forecast:tuning -- --control 9101 9110   the live forecast and the hybrid on seeds not looked at before
 *   npm run forecast:tuning -- --limits 301 305      all methods by group, the cases that make the error, and the error
 *                                                    that is left to somebody who knows the law of the invented demand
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

type Checked = BacktestCase & { group: string; best: number | null };
const error = (answer: number, real: number) => Math.abs(answer - real) / real;

/**
 * The best answer there is: the law of the invented demand is known, and of 300 futures drawn from it only those that
 * empty the cell within 7 days count, as in the error itself. What is left is chance; no forecast gets below it.
 */
function bestAnswer(law: DemandLaw, c: BacktestCase, random: () => number): number | null {
  const first = (Date.parse(c.origin) - Date.parse(SYNTHETIC_START)) / 86_400_000;
  const times = Array.from({ length: 300 }, () =>
    timeToDepletion(
      c.stock,
      Array.from({ length: 7 }, (_, i) => law(first + i, random)),
    ),
  ).filter((t): t is number => t !== null);
  return times.length ? leastRelativeError(times.sort((a, b) => a - b)) : null;
}

async function limits(seeds: number[]): Promise<void> {
  const checked: Checked[] = [];
  const reports: BacktestReport[] = [];
  const random = rng(2);
  for (const seed of seeds) {
    const laws = new Map<string, DemandLaw>();
    const rows = syntheticDemand(seed, 400, 180, laws);
    const products = new Map(rows.map((r) => [r.sku, { sku: r.sku, group: r.group }]));
    const onCase = (c: BacktestCase) => {
      const best = c.real === null ? null : bestAnswer(laws.get(c.productId)!, c, random);
      checked.push({ ...c, group: products.get(c.productId)!.group, best });
    };
    const loaded = rows.map((r) => ({ productId: r.sku, day: r.day, qty: r.qty }));
    reports.push(await backtest({ own: [], loaded, products, onCase }));
  }
  const emptied = checked.filter((c): c is Checked & { real: number } => c.real !== null);
  const groups = [...new Set(checked.map((c) => c.group))];
  for (const group of ['', ...groups]) {
    const own = emptied.filter((c) => !group || c.group === group);
    const scores = reports.map((r) => (group ? r.groups.find((g) => g.group === group)! : r.total));
    const count = (get: (r: (typeof scores)[number]) => number) =>
      scores.reduce((s, r) => s + get(r), 0);
    const censored = count((r) => r.censored);
    out(
      `\n${group || 'Все'}: опустела ${own.length}, не опустела ${censored}, за 36 ч ${count((r) => r.urgent)}`,
    );
    for (const m of METHODS) {
      const errors = own.map((c) => error(c.expected[m], c.real)).sort((a, b) => a - b);
      const agreed = count((r) => (r.methods[m].censoredAgreed ?? 0) * r.censored) / censored;
      out(
        `  ${m}: средняя ${pct(mean(errors))}, медиана ${pct(errors[errors.length >> 1])}, верно «дольше 7» ${pct(agreed)}, заданий ${count((r) => r.methods[m].tasks)}, пропущено ${count((r) => r.methods[m].missed)}, лишних ${count((r) => r.methods[m].extra)}`,
      );
    }
    const known = own.filter((c) => c.best !== null);
    out(
      `  знает закон спроса: средняя ${pct(mean(known.map((c) => error(c.best!, c.real))))} (без ответа ${own.length - known.length})`,
    );
  }
  const errors = emptied
    .map((c) => ({ ...c, error: error(c.expected.model, c.real) }))
    .sort((a, b) => b.error - a.error);
  const points = (list: typeof errors) =>
    pct(list.reduce((s, c) => s + c.error, 0) / errors.length);
  out('\nРабочий прогноз по настоящему сроку: доля проверок, средняя ошибка, вклад в п. п.');
  for (const [from, to] of [
    [0, 0.5],
    [0.5, 1],
    [1, 2],
    [2, 4],
    [4, 7],
  ]) {
    const part = errors.filter((c) => c.real > from && c.real <= to);
    out(
      `  ${from}–${to} дн.: ${pct(part.length / errors.length)}, ${pct(mean(part.map((c) => c.error)))}, ${points(part)}`,
    );
  }
  for (const top of [0.01, 0.05]) {
    const n = Math.round(errors.length * top);
    const [worst, rest] = [errors.slice(0, n), errors.slice(n)];
    const late = worst.filter((c) => c.expected.model > c.real).length / n;
    out(
      `  худшие ${top * 100} %: вклад ${points(worst)}, ошибка от ${pct(worst[n - 1].error)}, опоздали ${pct(late)}, по группам ${groups.map((g) => `${g} ${pct(worst.filter((c) => c.group === g).length / n)}`).join(', ')}; средняя остальных ${pct(mean(rest.map((c) => c.error)))}`,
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
  const [mode, from, to] = [argv[0], Number(argv[1]), Number(argv[2])];
  if (mode) {
    const check = { '--control': control, '--limits': limits }[mode];
    if (!check || !(from <= to))
      throw new Error('--control | --limits <первый seed> <последний seed>');
    await check(Array.from({ length: to - from + 1 }, (_, i) => from + i));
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
