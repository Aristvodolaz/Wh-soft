import { addDays } from './demand-history';

/** Deterministic generator (mulberry32): the same seed always gives the same numbers. */
export function rng(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const SYNTHETIC_START = '2026-01-05'; // Monday
const WEEKLY = [1.3, 1.1, 1, 1, 1.4, 0.8, 0.4]; // Monday first
/** Orders come and go at random: the number of units on a day follows Poisson around the expected demand. */
const PATTERNS: Array<{
  group: string;
  expected: (base: number, t: number, days: number, w: number) => number;
}> = [
  { group: 'Ровный спрос', expected: (base) => base },
  { group: 'Недельная сезонность', expected: (base, _t, _d, w) => base * WEEKLY[w] },
  { group: 'Без продаж в выходные', expected: (base, _t, _d, w) => (w < 5 ? base * 1.4 : 0) },
  { group: 'Растущий спрос', expected: (base, t, days) => base * (0.6 + (0.8 * t) / days) },
  { group: 'Скачок уровня', expected: (base, t, days) => (t < days * 0.6 ? base : base * 1.8) },
  { group: 'Разовые акции', expected: (base) => base },
  { group: 'Редкий спрос', expected: () => 0.25 },
  { group: 'Новый товар', expected: (base, t, days) => (t < days - 12 ? 0 : base) },
];

export interface SyntheticRow {
  sku: string;
  day: string;
  qty: number;
  group: string;
}

const poisson = (mean: number, random: () => number): number => {
  if (mean > 60) {
    const normal = Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    return Math.max(0, Math.round(mean + Math.sqrt(mean) * normal));
  }
  const limit = Math.exp(-mean);
  let n = 0;
  for (let p = random(); p > limit; p *= random()) n += 1;
  return n;
};

/** The rule behind a product: the sale of day `t`, drawn anew with every call. */
export type DemandLaw = (t: number, random: () => number) => number;

/** Invented demand for checking the method. It says nothing about the accuracy at a real warehouse. */
export function syntheticDemand(
  seed: number,
  products = 400,
  days = 180,
  laws?: Map<string, DemandLaw>,
): SyntheticRow[] {
  const random = rng(seed);
  const rows: SyntheticRow[] = [];
  for (let i = 0; i < products; i += 1) {
    const { group, expected } = PATTERNS[i % PATTERNS.length];
    const base = 4 * Math.exp(random() * 3); // from 4 to 80 units a day
    const sku = `S-${String(i + 1).padStart(4, '0')}`;
    const law: DemandLaw = (t, draw) => {
      let qty = poisson(expected(base, t, days, t % 7), draw);
      if (group === 'Разовые акции' && draw() < 0.02) qty *= 8;
      if (group === 'Редкий спрос' && qty > 0) qty *= 1 + Math.floor(draw() * 5);
      return qty;
    };
    laws?.set(sku, law);
    for (let t = 0; t < days; t += 1) {
      const qty = law(t, random);
      if (qty > 0) rows.push({ sku, day: addDays(SYNTHETIC_START, t), qty, group });
    }
  }
  return rows;
}
