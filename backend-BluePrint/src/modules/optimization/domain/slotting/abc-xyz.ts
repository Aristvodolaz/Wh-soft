export type AbcClass = 'A' | 'B' | 'C';
export type XyzClass = 'X' | 'Y' | 'Z';

/** Whole calendar days of the organization before today. */
export const WINDOW_DAYS = 90;
const WEEKS = Math.ceil(WINDOW_DAYS / 7);

/**
 * Units per week, oldest first. `week` counts back from yesterday. 90 days are 12 whole weeks and 6 days, so the
 * oldest, shorter week is raised to seven days: otherwise it would look like a drop in demand.
 */
export function weeklyUnits(rows: Array<{ week: number; units: number }>): number[] {
  const weekly = new Array<number>(WEEKS).fill(0);
  for (const { week, units } of rows) weekly[WEEKS - 1 - week] += units;
  weekly[0] *= 7 / (WINDOW_DAYS - 7 * (WEEKS - 1));
  return weekly;
}

export interface SkuDemand {
  productId: string;
  sku: string;
  /** Pick lines (OUTBOUND movements) in the rolling window — the travel driver. */
  picks: number;
  /** Units shipped per week inside the window, oldest → newest. */
  weeklyUnits: number[];
}

export interface Classified<T extends SkuDemand = SkuDemand> {
  item: T;
  abc: AbcClass;
  xyz: XyzClass;
  /** Coefficient of variation of weekly demand (σ/μ); Infinity when μ = 0. */
  cv: number;
  /** Share of total picks, 0..1. */
  pickShare: number;
  /** Why this class, for the manager. */
  reason: string;
}

export interface AbcXyzThresholds {
  /** Cumulative pick share covered by class A (default 0.80). */
  a: number;
  /** Cumulative pick share covered by A+B (default 0.95). */
  b: number;
  /** CV upper bound for X (default 0.5). */
  x: number;
  /** CV upper bound for Y (default 1.0). */
  y: number;
}

export const DEFAULT_THRESHOLDS: AbcXyzThresholds = { a: 0.8, b: 0.95, x: 0.5, y: 1.0 };

export type AbcXyzMatrix = Record<AbcClass, Record<XyzClass, number>>;

export function coefficientOfVariation(values: number[]): number {
  if (!values.length) return Infinity;
  const mu = values.reduce((s, v) => s + v, 0) / values.length;
  if (mu <= 0) return Infinity;
  const variance = values.reduce((s, v) => s + (v - mu) ** 2, 0) / values.length;
  return Math.sqrt(variance) / mu;
}

export function classifyXyz(cv: number, t: AbcXyzThresholds = DEFAULT_THRESHOLDS): XyzClass {
  if (cv <= t.x) return 'X';
  if (cv <= t.y) return 'Y';
  return 'Z';
}

// toLocaleString builds a formatter on every call: 1.9 s of the 2.2 s plan for 5000 products.
const TENTHS = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 });
const WHOLE = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 0 });
const pct = (share: number): string => `${(share < 0.1 ? TENTHS : WHOLE).format(share * 100)} %`;

function explain(
  c: { picks: number; abc: AbcClass; xyz: XyzClass; cv: number; pickShare: number },
  t: AbcXyzThresholds,
): string {
  if (c.picks <= 0)
    return `За ${WINDOW_DAYS} дней отгрузок не было. Класс ${c.abc}${c.xyz} — до появления истории.`;
  const abc = {
    A: `входит в первые ${pct(t.a)} отборов`,
    B: `входит в отборы от ${pct(t.a)} до ${pct(t.b)}`,
    C: `после первых ${pct(t.b)} отборов`,
  }[c.abc];
  const xyz = { X: `X — до ${pct(t.x)}`, Y: `Y — до ${pct(t.y)}`, Z: `Z — больше ${pct(t.y)}` }[
    c.xyz
  ];
  return `Строк отбора: ${c.picks} (${pct(c.pickShare)} всех), ${abc}. Спрос по неделям колеблется на ${pct(c.cv)} (${xyz}).`;
}

/**
 * ABC by pick-frequency Pareto: a SKU is A while the cumulative share *before* it is
 * below the A threshold (so the SKU that crosses the line stays in A); same for B.
 * XYZ by coefficient of variation of weekly demand over the rolling window.
 */
export function classifyAbcXyz<T extends SkuDemand>(
  skus: T[],
  thresholds: AbcXyzThresholds = DEFAULT_THRESHOLDS,
): { items: Classified<T>[]; matrix: AbcXyzMatrix } {
  const total = skus.reduce((s, k) => s + k.picks, 0);
  const sorted = [...skus].sort((a, b) => b.picks - a.picks || a.sku.localeCompare(b.sku));

  let cum = 0;
  const items: Classified<T>[] = sorted.map((item) => {
    const before = total > 0 ? cum / total : 1;
    let abc: AbcClass;
    if (item.picks <= 0) abc = 'C';
    else if (before < thresholds.a) abc = 'A';
    else if (before < thresholds.b) abc = 'B';
    else abc = 'C';
    cum += item.picks;
    const cv = coefficientOfVariation(item.weeklyUnits);
    const c = {
      abc,
      xyz: classifyXyz(cv, thresholds),
      cv,
      pickShare: total > 0 ? item.picks / total : 0,
    };
    return { item, ...c, reason: explain({ ...c, picks: item.picks }, thresholds) };
  });

  const matrix: AbcXyzMatrix = {
    A: { X: 0, Y: 0, Z: 0 },
    B: { X: 0, Y: 0, Z: 0 },
    C: { X: 0, Y: 0, Z: 0 },
  };
  for (const c of items) matrix[c.abc][c.xyz]++;
  return { items, matrix };
}
