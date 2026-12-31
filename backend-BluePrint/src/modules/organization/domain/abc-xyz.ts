/**
 * ABC/XYZ classification of products by outbound demand. Pure functions, no I/O.
 *
 * ABC (value share by quantity, since micro products carry no price):
 *   products sorted by total outbound quantity, largest first. A while the running share before the
 *   product is below 80 %, B below 95 %, C for the rest. The top product is always A.
 * XYZ (demand stability): coefficient of variation (stddev / mean) of weekly outbound quantity over
 *   the same weeks, zero weeks included. X <= 0.10, Y <= 0.25, Z above.
 * Products without outbound in the window are not classified.
 */

export const ANALYSIS_WEEKS = 12;
export const ABC_A_CUTOFF = 0.8;
export const ABC_B_CUTOFF = 0.95;
export const XYZ_X_MAX_CV = 0.1;
export const XYZ_Y_MAX_CV = 0.25;

export interface ProductDemand {
  productId: string;
  name: string;
  sku: string;
  /** Outbound quantity per week. Index 0 is the current week, index ANALYSIS_WEEKS - 1 the oldest. */
  weekly: number[];
}

export interface ClassifiedProduct {
  productId: string;
  name: string;
  sku: string;
  total: number;
  weeklyAverage: number;
  share: number;
  cumulativeShare: number;
  abc: 'A' | 'B' | 'C';
  cv: number;
  xyz: 'X' | 'Y' | 'Z';
}

export interface AnalysisResult {
  weeks: number;
  total: number;
  items: ClassifiedProduct[];
  counts: Record<'A' | 'B' | 'C', number>;
  stability: Record<'X' | 'Y' | 'Z', number>;
}

export function classifyDemand(products: ProductDemand[]): AnalysisResult {
  const active = products
    .map((p) => ({ ...p, total: p.weekly.reduce((sum, q) => sum + q, 0) }))
    .filter((p) => p.total > 0)
    .sort((a, b) => b.total - a.total || a.sku.localeCompare(b.sku));

  const grandTotal = active.reduce((sum, p) => sum + p.total, 0);
  let running = 0;
  const items: ClassifiedProduct[] = active.map((p) => {
    const share = p.total / grandTotal;
    const before = running / grandTotal;
    running += p.total;
    const mean = p.total / ANALYSIS_WEEKS;
    const variance = p.weekly.reduce((sum, q) => sum + (q - mean) ** 2, 0) / ANALYSIS_WEEKS;
    const cv = mean > 0 ? Math.sqrt(variance) / mean : 0;
    return {
      productId: p.productId,
      name: p.name,
      sku: p.sku,
      total: p.total,
      weeklyAverage: round2(mean),
      share: round4(share),
      cumulativeShare: round4(running / grandTotal),
      abc: before < ABC_A_CUTOFF ? 'A' : before < ABC_B_CUTOFF ? 'B' : 'C',
      cv: round2(cv),
      xyz: cv <= XYZ_X_MAX_CV ? 'X' : cv <= XYZ_Y_MAX_CV ? 'Y' : 'Z',
    };
  });

  const counts = { A: 0, B: 0, C: 0 };
  const stability = { X: 0, Y: 0, Z: 0 };
  for (const item of items) {
    counts[item.abc] += 1;
    stability[item.xyz] += 1;
  }
  return { weeks: ANALYSIS_WEEKS, total: grandTotal, items, counts, stability };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;
