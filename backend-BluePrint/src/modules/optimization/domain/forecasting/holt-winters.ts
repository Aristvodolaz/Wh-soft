/**
 * Exponential smoothing with a self-tuned smoothing factor α and optional
 * multiplicative seasonality (Holt–Winters without trend — warehouse demand is
 * level + seasonal; a trend term over-fits on 90-day windows).
 *
 *   forecast:  ŷ(t)  = l(t−1) · s(t−m)
 *   level:     l(t)  = α · y(t)/s(t−m) + (1−α) · l(t−1)
 *   season:    s(t)  = γ · y(t)/l(t)   + (1−γ) · s(t−m)
 *
 * α (and γ) are NOT constants: for every series they are chosen by minimising
 * the mean squared one-step-ahead error over the training window (default 90 d).
 * Search = coarse grid + fine local refinement.
 *
 * An experiment, off in the live forecast (`rareShift`): goods sold on fewer than 40 % of days get a slow rate
 * instead (Teunter–Syntetos–Babai, tsb() below), as long as the last days look like the ones before.
 */

const EPS = 1e-6;
/** A weekday below this share of the usual demand is a day off: its sales say nothing about the level. */
const DAY_OFF = 0.05;

/** Chosen on invented data: docs/business-plan/FORECAST_ACCURACY_REPORT.md. */
const SPARSE_SHARE = 0.4;
const SPARSE_SALES = 8;
const TSB_SIZE = 0.1;
const TSB_CHANCE = 0.05;
/** Limit for the experiment; the accuracy check shows it next to the live forecast. */
export const RARE_SHIFT = 2;
/** 90 % quantile: the demand a refill has to be ready for. */
export const Z_90 = 1.2816;

export interface FitOptions {
  /** Season length in observations (7 = weekly seasonality on daily data). */
  seasonLength?: number;
  /** Use only the last N observations for fitting. */
  window?: number;
  /** Seasonal model must beat the non-seasonal one by this factor to be used. */
  seasonalityGain?: number;
  /**
   * How many standard errors the last days may differ from the ones before for the method of rare sales to be used.
   * Default 0: the method is off until the history of a client proves it better.
   */
  rareShift?: number;
}

export interface HoltWintersFit {
  alpha: number;
  gamma: number | null;
  mse: number;
  rmse: number;
  /** Std of one-step-ahead errors (≈ per-period forecast uncertainty). */
  residualStd: number;
  level: number;
  seasonal: number[];
  seasonLength: number;
  seasonalityUsed: boolean;
  /** Number of observations used. */
  n: number;
  /** Position inside the season of the first FUTURE observation. */
  nextPhase: number;
}

interface Init {
  level: number;
  seasonal: number[];
}

function mean(a: number[]): number {
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function initState(y: number[], m: number, seasonal: boolean): Init {
  if (!seasonal) return { level: mean(y.slice(0, Math.min(y.length, 7))), seasonal: [1] };

  // Seasonal indices are estimated from the first 2 seasons only; the rest of the
  // series is out-of-sample for them, so tuning cannot simply memorise noise.
  const seasons = Math.min(2, Math.floor(y.length / m));
  const seasonMeans: number[] = [];
  for (let k = 0; k < seasons; k++) seasonMeans.push(mean(y.slice(k * m, k * m + m)));

  const s: number[] = [];
  for (let i = 0; i < m; i++) {
    const ratios: number[] = [];
    for (let k = 0; k < seasons; k++) {
      if (seasonMeans[k] > EPS) ratios.push(y[k * m + i] / seasonMeans[k]);
    }
    s.push(ratios.length ? mean(ratios) : 1);
  }
  const sm = mean(s) || 1;
  return {
    level: Math.max(seasonMeans[0], EPS),
    seasonal: s.map((v) => v / sm),
  };
}

interface RunResult {
  mse: number;
  level: number;
  seasonal: number[];
  errors: number[];
}

function run(
  y: number[],
  m: number,
  alpha: number,
  gamma: number | null,
  init: Init,
  warm: number,
): RunResult {
  const seasonal = gamma !== null;
  let l = init.level;
  const s = init.seasonal.slice();
  const period = seasonal ? m : 1;
  let sse = 0;
  let cnt = 0;
  const errors: number[] = [];

  for (let t = 0; t < y.length; t++) {
    const idx = t % period;
    const st = seasonal ? s[idx] : 1;
    const e = y[t] - l * st;
    if (t >= warm) {
      sse += e * e;
      cnt++;
      errors.push(e);
    }
    if (st >= DAY_OFF) l = alpha * (y[t] / st) + (1 - alpha) * l;
    // An index above m would mean more than the whole week sold on one day.
    if (seasonal) s[idx] = Math.min(gamma! * (y[t] / Math.max(l, EPS)) + (1 - gamma!) * st, m);
  }
  return { mse: cnt ? sse / cnt : Infinity, level: l, seasonal: s, errors };
}

/**
 * Error of one candidate, as in run(), without keeping anything. This is the hot loop: hundreds of candidates
 * per product. The sum only grows, so a candidate already worse than the best one is dropped at once.
 */
function score(
  y: number[],
  alpha: number,
  gamma: number | null,
  init: Init,
  warm: number,
  best: number,
  s: Float64Array,
): number {
  const cnt = y.length - warm;
  if (cnt <= 0) return Infinity;
  const limit = best * cnt;
  const keep = 1 - alpha;
  let l = init.level;
  let sse = 0;
  if (gamma === null) {
    for (let t = 0; t < y.length; t++) {
      const e = y[t] - l;
      if (t >= warm) sse += e * e;
      l = alpha * y[t] + keep * l;
    }
    return sse / cnt;
  }
  const m = s.length;
  for (let i = 0; i < m; i++) s[i] = init.seasonal[i];
  const keepSeason = 1 - gamma;
  for (let t = 0, idx = 0; t < y.length; t++) {
    const st = s[idx];
    const e = y[t] - l * st;
    if (t >= warm) {
      sse += e * e;
      if (sse > limit) return Infinity;
    }
    if (st >= DAY_OFF) l = alpha * (y[t] / st) + keep * l;
    const next = gamma * (y[t] / (l > EPS ? l : EPS)) + keepSeason * st;
    s[idx] = next > m ? m : next;
    if (++idx === m) idx = 0;
  }
  return sse / cnt;
}

function frange(lo: number, hi: number, step: number): number[] {
  const out: number[] = [];
  for (let v = lo; v <= hi + 1e-9; v += step) out.push(Math.round(v * 1e4) / 1e4);
  return out;
}

function tune(
  y: number[],
  m: number,
  seasonal: boolean,
  warm: number,
): { alpha: number; gamma: number | null; res: RunResult; init: Init } {
  const init = initState(y, m, seasonal);
  const coarse = frange(0.05, 0.95, 0.05);
  const scratch = new Float64Array(m);
  let best = { alpha: 0.3, gamma: seasonal ? 0.2 : null, mse: Infinity } as {
    alpha: number;
    gamma: number | null;
    mse: number;
  };

  const consider = (alpha: number, gamma: number | null): void => {
    const mse = score(y, alpha, gamma, init, warm, best.mse, scratch);
    if (mse < best.mse - 1e-12) best = { alpha, gamma, mse };
  };

  for (const a of coarse) {
    if (seasonal) for (const g of coarse) consider(a, g);
    else consider(a, null);
  }
  // Fine refinement around the coarse optimum
  const aFine = frange(
    clamp(best.alpha - 0.04, 0.01, 0.99),
    clamp(best.alpha + 0.04, 0.01, 0.99),
    0.01,
  );
  if (seasonal) {
    const g0 = best.gamma as number;
    const gFine = frange(clamp(g0 - 0.04, 0.01, 0.99), clamp(g0 + 0.04, 0.01, 0.99), 0.01);
    for (const a of aFine) for (const g of gFine) consider(a, g);
  } else {
    for (const a of aFine) consider(a, null);
  }

  return {
    alpha: best.alpha,
    gamma: best.gamma,
    res: run(y, m, best.alpha, best.gamma, init, warm),
    init,
  };
}

/**
 * Teunter–Syntetos–Babai for rare sales: the size of a sale (updated on sales) times the chance of a sale
 * (updated every day, so the forecast fades when the sales stop; Croston's does not).
 */
function tsb(y: number[], warm: number): RunResult {
  const start = y.slice(0, 28);
  const sold = start.filter((v) => v > 0);
  let chance = sold.length / start.length;
  let size = mean(sold);
  const errors: number[] = [];
  y.forEach((v, t) => {
    if (t >= warm) errors.push(v - chance * size);
    chance += TSB_CHANCE * ((v > 0 ? 1 : 0) - chance);
    if (v > 0) size += TSB_SIZE * (v - size);
  });
  return { mse: mean(errors.map((e) => e * e)), level: chance * size, seasonal: [1], errors };
}

/** From the first sale on: the days before it say nothing. */
const sinceFirstSale = (y: number[]) => y.slice(y.findIndex((v) => v > 0));

/** Is the sum of the last days what the days before them promise? Any doubt leaves the product to smoothing. */
function steady(y: number[], shift: number): boolean {
  return [3, 7, 14, 28].every((k) => {
    const before = y.slice(0, -k);
    if (before.length < k) return true;
    const usual = mean(before);
    const std = Math.sqrt(mean(before.map((v) => (v - usual) ** 2)));
    return Math.abs(mean(y.slice(-k)) - usual) <= (shift * std) / Math.sqrt(k);
  });
}

/** The same method for any product; only the accuracy check asks for it. */
export const tsbRate = (y: number[]): number => tsb(sinceFirstSale(y), 0).level;

/** Croston with the Syntetos–Boylan correction: size and interval change only on sales. For the accuracy check. */
export function crostonSba(y: number[], alpha = 0.05): number {
  const at = y.flatMap((v, i) => (v > 0 ? [i] : []));
  if (!at.length) return 0;
  const first = at.slice(0, 4);
  let size = mean(first.map((i) => y[i]));
  let interval = (first[first.length - 1] + 1) / first.length;
  let last = -1;
  for (const i of at) {
    size += alpha * (y[i] - size);
    interval += alpha * (i - last - interval);
    last = i;
  }
  return ((1 - alpha / 2) * size) / interval;
}

/** Whether the experiment takes the product; `y` holds no negative values. */
export function isRare(y: number[], shift: number): boolean {
  if (shift <= 0) return false;
  const sales = y.filter((v) => v > 0).length;
  // Counted from the first sale: a new product sold every day is not a rare one.
  const known = sinceFirstSale(y);
  return sales >= SPARSE_SALES && sales / known.length < SPARSE_SHARE && steady(known, shift);
}

export function fitHoltWinters(series: number[], opts: FitOptions = {}): HoltWintersFit {
  const m = opts.seasonLength ?? 7;
  const window = opts.window ?? 90;
  const y = series.slice(-window).map((v) => (Number.isFinite(v) && v > 0 ? v : 0));
  const n = y.length;
  // With fewer than three sales per weekday the indices mostly repeat chance, so the proof must be stronger.
  const sales = y.filter((v) => v > 0).length;
  const sparse = isRare(y, opts.rareShift ?? 0);
  const gain = opts.seasonalityGain ?? (sparse || sales < 3 * m ? 0.5 : 0.9);

  if (n === 0) {
    return {
      alpha: 0.3,
      gamma: null,
      mse: 0,
      rmse: 0,
      residualStd: 0,
      level: 0,
      seasonal: [1],
      seasonLength: m,
      seasonalityUsed: false,
      n: 0,
      nextPhase: 0,
    };
  }

  // Both models are scored over the same range so their MSEs are comparable.
  const canSeason = m > 1 && n >= 3 * m;
  const warm = canSeason ? 2 * m : Math.min(3, Math.max(n - 1, 0));
  const plain = tune(y, m, false, warm);
  let chosen: { alpha: number; gamma: number | null; res: RunResult; init: Init } = plain;
  let seasonalityUsed = false;

  if (canSeason) {
    const seas = tune(y, m, true, warm);
    if (seas.res.mse < plain.res.mse * gain) {
      chosen = seas;
      seasonalityUsed = true;
    }
  }

  if (sparse && !seasonalityUsed) {
    const known = sinceFirstSale(y);
    chosen = { ...plain, alpha: TSB_SIZE, res: tsb(known, Math.min(warm, known.length - 1)) };
  }

  const { res } = chosen;
  const errMean = mean(res.errors);
  const variance = res.errors.length
    ? res.errors.reduce((s, e) => s + (e - errMean) ** 2, 0) / res.errors.length
    : 0;

  const seasonal = seasonalityUsed ? res.seasonal : [1];
  const sm = mean(seasonal) || 1;

  return {
    alpha: chosen.alpha,
    gamma: chosen.gamma,
    mse: res.mse === Infinity ? 0 : res.mse,
    rmse: res.mse === Infinity ? 0 : Math.sqrt(res.mse),
    residualStd: Math.sqrt(variance),
    // The indices drift away from a mean of 1; the level takes the difference, so the product stays the same.
    level: res.level * sm,
    seasonal: seasonal.map((v) => v / sm),
    seasonLength: seasonalityUsed ? m : 1,
    seasonalityUsed,
    n,
    nextPhase: seasonalityUsed ? n % m : 0,
  };
}

/** Point forecast for the next `h` periods. */
export function forecast(fit: HoltWintersFit, h: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < h; k++) {
    const s = fit.seasonal[(fit.nextPhase + k) % fit.seasonal.length];
    out.push(Math.max(0, fit.level * s));
  }
  return out;
}

/**
 * Time (in periods, fractional) until `stock` is exhausted.
 * `z` > 0 makes the estimate conservative: cumulative demand is inflated by
 * z·σ·√k (σ = per-period forecast error std), i.e. the upper z-quantile of demand.
 * Returns null when stock outlasts the forecast horizon.
 */
export function timeToDepletion(
  stock: number,
  forecasts: number[],
  sigma = 0,
  z = 0,
): number | null {
  if (stock <= 0) return 0;
  let cum = 0;
  let prev = 0;
  for (let i = 0; i < forecasts.length; i++) {
    cum += Math.max(0, forecasts[i]);
    const upper = cum + z * sigma * Math.sqrt(i + 1);
    if (upper >= stock) {
      const step = upper - prev;
      return i + (step > EPS ? (stock - prev) / step : 0);
    }
    prev = upper;
  }
  return null;
}

/**
 * Whole days on which the warehouse recorded demand, so that a day without data is not taken for a day
 * without sales. Before the first record there is no data. After the last one, a silent day is a real zero
 * only when the system itself ships from this warehouse (`live`). Today is not over yet and is left out.
 * `idle` is the number of days between `end` and today that the forecast has to skip.
 */
export function observedPeriod(
  days: string[],
  today: string,
  live: boolean,
): { end: string; length: number; idle: number } {
  const DAY = 86_400_000;
  const now = Date.parse(today);
  const past = days.map((d) => Date.parse(d)).filter((t) => t < now);
  if (past.length === 0) return { end: today, length: 1, idle: 0 };
  const first = past.reduce((a, b) => Math.min(a, b));
  const end = live ? now - DAY : past.reduce((a, b) => Math.max(a, b));
  return {
    end: new Date(end).toISOString().slice(0, 10),
    length: (end - first) / DAY + 1,
    idle: (now - DAY - end) / DAY,
  };
}

/** Fill a dense daily series from sparse (date → qty) rows; oldest → newest. */
export function buildDailySeries(
  rows: Array<{ day: string; qty: number }>,
  endDay: string,
  days: number,
): number[] {
  const DAY = 86_400_000;
  const end = Date.parse(endDay);
  const out = new Array<number>(days).fill(0);
  for (const r of rows) {
    const i = days - 1 - (end - Date.parse(r.day)) / DAY;
    if (i >= 0 && i < days) out[i] += Number(r.qty);
  }
  return out;
}
