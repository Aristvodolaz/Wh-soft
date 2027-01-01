import { ActualStock, CellMove, CellStock } from './actual-stock';
import {
  addDays,
  cleanDemand,
  DemandPoint,
  enoughHistory,
  mergeDemand,
  trainingDemand,
} from './demand-history';
import { pathTimes } from './demand-paths';
import { rng } from './synthetic-demand';
import {
  crostonSba,
  fitHoltWinters,
  forecast,
  isRare,
  RARE_SHIFT,
  timeToDepletion,
  tsbRate,
  Z_90,
} from './holt-winters';

/**
 * Accuracy check on history. Every window repeats what the product does in the morning of `origin`: it gets the
 * 90 days before (trainingDemand reads nothing later), forecasts, and is compared with the next 7 days as they
 * were, without any cleaning.
 *
 * Time to zero. Without `cells` the stock is assumed: 2, 4 and 6 days of the average sale of the last 28 training
 * days. With them it is the stock the cell had that morning, written off by the sales from this cell (CellStock). The same stock is written off by the forecast (p) and by the real sales (f):
 *   error = |p − f| / f, for the cases in which the real sales did empty the cell within the 7 days.
 * If they did not, f is unknown (censored): such a case has no error and is counted separately.
 * Demand: WAPE = Σ|forecast − fact| / Σ fact.
 *
 * `hybrid` is the live forecast with the experiment for rare sales switched on.
 * `paths` is the experiment of demand-paths.ts: its demand is the live forecast, its times come from many futures.
 * Refills: a task is due when the cautious estimate is within DEADLINE_DAYS, as in the live forecast. `missed` are the
 * cells the sales emptied within that time without a task, `extra` the tasks for cells they did not. The simple methods
 * get their caution from how the last 28 training days varied around their rate.
 */
export const METHODS = ['model', 'hybrid', 'paths', 'mean7', 'mean28', 'sba', 'tsb'] as const;
export type Method = (typeof METHODS)[number];
export const TARGET_ERROR = 0.114;

const TRAIN_DAYS = 90;
const TEST_DAYS = 7;
const COVER_DAYS = [2, 4, 6];
/** A forecast that never empties the cell counts as this many days. */
const HORIZON = 60;
/** Default lead time and safety margin: 24 + 12 hours. */
const DEADLINE_DAYS = 1.5;

export interface BacktestInput {
  /** Shipments recorded by the system. */
  own: DemandPoint[];
  /** History from a file, not cleaned. */
  loaded: DemandPoint[];
  products: Map<string, { sku: string; group?: string }>;
  /** The first day that is not over yet. Default: the day after the last record. */
  today?: string;
  stepDays?: number;
  maxWindows?: number;
  /** Leave out the newest windows: they are kept for one independent check after the settings are chosen. */
  skipWindows?: number;
  /** Real stock and movements of the cells. */
  cells?: CellMove[];
  /** Limit of the hybrid, to compare its settings. */
  rareShift?: number;
  /** Every checked time to zero, to look for the cases that make the error. */
  onCase?: (c: BacktestCase) => void;
}

export interface BacktestCase {
  productId: string;
  origin: string;
  stock: number;
  /** Null: the sales did not empty the cell within the 7 days. */
  real: number | null;
  expected: Record<Method, number>;
}

export interface MethodScore {
  /** Mean of |p − f| / f. Null when no cell was emptied. */
  depletionError: number | null;
  depletionErrorMedian: number | null;
  /** Share of cases with an error up to 11.4 %. */
  withinTarget: number | null;
  /** Mean of (p − f) / f: above zero the forecast is late, below it is early. */
  depletionBias: number | null;
  /** Share of cases in which the forecast emptied the cell before the sales did, and after. */
  early: number | null;
  late: number | null;
  /** Of the censored cases, the share for which the forecast also said "longer than 7 days". */
  censoredAgreed: number | null;
  /** Error of the demand of a whole week and of a single day. */
  wapeWeek: number | null;
  wapeDay: number | null;
  /** Refill tasks, cells emptied without one, and tasks for cells that lasted longer than the time of a refill. */
  tasks: number;
  missed: number;
  extra: number;
}

export interface Score {
  /** Product-windows with enough history: these are scored. */
  cases: number;
  /** Product-windows with too little history. */
  insufficient: number;
  /** Scored product-windows without a single sale in the 7 days. */
  zeroDemand: number;
  /** Stock write-offs that reached zero within the 7 days, and those that did not. */
  depleted: number;
  censored: number;
  /** Of the depleted ones, those emptied within the time of a refill. */
  urgent: number;
  methods: Record<Method, MethodScore>;
}

export interface BacktestReport {
  /** Null: only sales are known and the stock is assumed. */
  actualStock: ActualStock | null;
  /** Weeks not checked because the whole warehouse has no records on a day it normally does: a gap is not "no sales". */
  gapWindows: number;
  windows: Array<{ trainFrom: string; testFrom: string; testTo: string }>;
  products: number;
  /** Products that never had enough history, share of all. */
  insufficientProducts: number;
  insufficientShare: number;
  total: Score;
  groups: Array<{ group: string; products: number } & Score>;
  skus: Array<{ sku: string; group: string } & Score>;
}

interface Tally {
  cases: number;
  insufficient: number;
  zeroDemand: number;
  depleted: number;
  censored: number;
  urgent: number;
  fact: number;
  methods: Record<
    Method,
    {
      errors: number[];
      early: number;
      late: number;
      agreed: number;
      week: number;
      day: number;
      tasks: number;
      missed: number;
    }
  >;
}

const emptyTally = (): Tally => ({
  cases: 0,
  insufficient: 0,
  zeroDemand: 0,
  depleted: 0,
  censored: 0,
  urgent: 0,
  fact: 0,
  methods: Object.fromEntries(
    METHODS.map((method) => [
      method,
      { errors: [], early: 0, late: 0, agreed: 0, week: 0, day: 0, tasks: 0, missed: 0 },
    ]),
  ) as unknown as Tally['methods'],
});
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const share = (part: number, whole: number) =>
  whole > 0 ? Math.round((part / whole) * 10_000) / 10_000 : null;

function merge(into: Tally, from: Tally): void {
  for (const key of [
    'cases',
    'insufficient',
    'zeroDemand',
    'depleted',
    'censored',
    'urgent',
    'fact',
  ] as const) {
    into[key] += from[key];
  }
  for (const method of METHODS) {
    const [a, b] = [into.methods[method], from.methods[method]];
    for (const error of b.errors) a.errors.push(error);
    for (const key of ['early', 'late', 'agreed', 'week', 'day', 'tasks', 'missed'] as const)
      a[key] += b[key];
  }
}

function score(t: Tally): Score {
  const methods = Object.fromEntries(
    METHODS.map((method) => {
      const { errors: signed, early, late, agreed, week, day, tasks, missed } = t.methods[method];
      const errors = signed.map(Math.abs);
      const sorted = [...errors].sort((a, b) => a - b);
      const middle = sorted.length >> 1;
      return [
        method,
        {
          depletionError: share(sum(errors), errors.length),
          depletionErrorMedian: errors.length
            ? share(
                sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
                1,
              )
            : null,
          withinTarget: share(errors.filter((e) => e <= TARGET_ERROR).length, errors.length),
          depletionBias: share(sum(signed), signed.length),
          early: share(early, signed.length),
          late: share(late, signed.length),
          censoredAgreed: share(agreed, t.censored),
          wapeWeek: share(week, t.fact),
          wapeDay: share(day, t.fact),
          tasks,
          missed,
          extra: tasks - (t.urgent - missed),
        },
      ];
    }),
  ) as Record<Method, MethodScore>;
  const { cases, insufficient, zeroDemand, depleted, censored, urgent } = t;
  return { cases, insufficient, zeroDemand, depleted, censored, urgent, methods };
}

/** Group for a product without its own one: how often it is sold. */
function rhythm(activeDays: number, days: number): string {
  const part = activeDays / days;
  if (part >= 0.6) return 'Продаётся почти каждый день';
  return part >= 0.2 ? 'Продаётся несколько раз в неделю' : 'Продаётся редко';
}

/** `pause` lets a server answer other requests between products. */
export async function backtest(
  input: BacktestInput,
  pause: () => Promise<unknown> = async () => undefined,
): Promise<BacktestReport> {
  const {
    own,
    loaded,
    products,
    stepDays = 7,
    maxWindows = Infinity,
    skipWindows = 0,
    rareShift = RARE_SHIFT,
  } = input;
  const actual = new Map<string, Map<string, number>>();
  let first = '9999';
  let last = '';
  for (const p of mergeDemand(own, loaded)) {
    if (input.today && p.day >= input.today) continue;
    if (p.day < first) first = p.day;
    if (p.day > last) last = p.day;
    const days = actual.get(p.productId) ?? new Map<string, number>();
    days.set(p.day, (days.get(p.day) ?? 0) + p.qty);
    actual.set(p.productId, days);
  }

  const ownDays = [...new Set(own.map((p) => p.day))].sort();
  const gaps = new Set(
    cleanDemand(
      loaded.filter((p) => !input.today || p.day < input.today),
      ownDays,
      ownDays[0],
    ).gapDays,
  );
  const origins: string[] = [];
  let gapWindows = 0;
  if (last) {
    for (
      let origin = addDays(last, 1 - TEST_DAYS - skipWindows * stepDays);
      addDays(origin, -TRAIN_DAYS) >= first && origins.length + gapWindows < maxWindows;
      origin = addDays(origin, -stepDays)
    ) {
      if (Array.from({ length: TEST_DAYS }, (_, i) => addDays(origin, i)).some((d) => gaps.has(d)))
        gapWindows += 1;
      else origins.unshift(origin);
    }
  }

  const cells = input.cells && new CellStock(input.cells);
  const tallies = new Map<string, Tally>();
  for (const productId of actual.keys()) tallies.set(productId, emptyTally());
  const random = rng(1);
  let handled = 0;
  for (const origin of origins) {
    const training = trainingDemand(own, loaded, origin, TRAIN_DAYS);
    for (const [productId, days] of actual) {
      if (++handled % 50 === 0) await pause();
      const tally = tallies.get(productId)!;
      const series = training.series(productId);
      if (!enoughHistory(series)) {
        tally.insufficient += 1;
        continue;
      }
      const fact = Array.from({ length: TEST_DAYS }, (_, i) => days.get(addDays(origin, i)) ?? 0);
      // The simple forecasts take the days as they were recorded: that is what a person does in a table.
      const mean = (n: number) =>
        sum(Array.from({ length: n }, (_, i) => days.get(addDays(origin, -1 - i)) ?? 0)) / n;
      const horizon = training.idle + HORIZON;
      const model = fitHoltWinters(series, { window: TRAIN_DAYS });
      // Only rare goods are fitted again: for all others the hybrid is the same forecast.
      const hybrid = isRare(series, rareShift)
        ? fitHoltWinters(series, { window: TRAIN_DAYS, rareShift })
        : model;
      const live = forecast(model, horizon).slice(training.idle);
      const daily: Record<Method, number[]> = {
        model: live,
        paths: live,
        hybrid: forecast(hybrid, horizon).slice(training.idle),
        mean7: new Array<number>(HORIZON).fill(mean(7)),
        mean28: new Array<number>(HORIZON).fill(mean(28)),
        sba: new Array<number>(HORIZON).fill(crostonSba(series)),
        tsb: new Array<number>(HORIZON).fill(tsbRate(series)),
      };

      tally.cases += 1;
      if (cells?.hadStockout(productId, addDays(origin, -TRAIN_DAYS), TRAIN_DAYS)) {
        cells.stats.stockoutTraining += 1;
      }
      if (cells?.hadStockout(productId, origin, TEST_DAYS)) cells.stats.stockoutWeeks += 1;
      else {
        const sold = sum(fact);
        tally.fact += sold;
        if (sold === 0) tally.zeroDemand += 1;
        for (const method of METHODS) {
          const week = daily[method].slice(0, TEST_DAYS);
          tally.methods[method].week += Math.abs(sum(week) - sold);
          tally.methods[method].day += sum(week.map((qty, i) => Math.abs(qty - fact[i])));
        }
      }
      const known = cells?.at(productId, origin);
      const checks = cells
        ? known
          ? [known]
          : []
        : COVER_DAYS.map((cover) => ({ stock: Math.ceil(mean(28) * cover), sales: fact })).filter(
            (c) => c.stock > 0,
          );
      const recent = series.slice(-28);
      const spread = (rate: number) =>
        Math.sqrt(sum(recent.map((qty) => (qty - rate) ** 2)) / recent.length);
      const sigma = (method: Method) => {
        if (method === 'model') return model.residualStd;
        return method === 'hybrid' ? hybrid.residualStd : spread(daily[method][0]);
      };
      const byPaths = pathTimes(
        series,
        model.seasonalityUsed,
        live,
        checks.map((c) => c.stock),
        random,
      );
      checks.forEach(({ stock, sales }, i) => {
        const real = timeToDepletion(stock, sales);
        if (real === null) tally.censored += 1;
        else tally.depleted += 1;
        const urgent = real !== null && real <= DEADLINE_DAYS;
        if (urgent) tally.urgent += 1;
        const times = byPaths[i];
        const answers = {} as Record<Method, number>;
        for (const method of METHODS) {
          const m = tally.methods[method];
          const safe =
            method === 'paths'
              ? times.safe
              : timeToDepletion(stock, daily[method], sigma(method), Z_90);
          if (safe !== null && safe <= DEADLINE_DAYS) m.tasks += 1;
          else if (urgent) m.missed += 1;
          const expected =
            method === 'paths'
              ? times.expected
              : (timeToDepletion(stock, daily[method]) ?? HORIZON);
          answers[method] = expected;
          if (real !== null) {
            m.errors.push((expected - real) / real);
            if (expected < real) m.early += 1;
            else if (expected > real) m.late += 1;
          } else if (expected > TEST_DAYS) m.agreed += 1;
        }
        input.onCase?.({ productId, origin, stock, real, expected: answers });
      });
    }
  }

  const span = last ? (Date.parse(last) - Date.parse(first)) / 86_400_000 + 1 : 1;
  const total = emptyTally();
  const groups = new Map<string, { products: number; tally: Tally }>();
  const skus: BacktestReport['skus'] = [];
  for (const [productId, tally] of tallies) {
    const product = products.get(productId);
    const active = [...actual.get(productId)!.values()].filter((qty) => qty > 0).length;
    const name = product?.group || rhythm(active, span);
    const group = groups.get(name) ?? { products: 0, tally: emptyTally() };
    group.products += 1;
    merge(group.tally, tally);
    merge(total, tally);
    groups.set(name, group);
    skus.push({ sku: product?.sku ?? productId, group: name, ...score(tally) });
  }
  const insufficientProducts = skus.filter((s) => s.cases === 0).length;
  return {
    actualStock: cells?.stats ?? null,
    gapWindows,
    windows: origins.map((origin) => ({
      trainFrom: addDays(origin, -TRAIN_DAYS),
      testFrom: origin,
      testTo: addDays(origin, TEST_DAYS - 1),
    })),
    products: skus.length,
    insufficientProducts,
    insufficientShare: share(insufficientProducts, skus.length) ?? 0,
    total: score(total),
    groups: [...groups]
      .map(([group, g]) => ({ group, products: g.products, ...score(g.tally) }))
      .sort((a, b) => a.group.localeCompare(b.group, 'ru')),
    skus: skus.sort((a, b) => a.sku.localeCompare(b.sku, 'ru')),
  };
}
