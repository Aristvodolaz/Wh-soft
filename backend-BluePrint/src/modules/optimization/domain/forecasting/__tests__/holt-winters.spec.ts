import {
  buildDailySeries,
  fitHoltWinters,
  forecast,
  observedPeriod,
  RARE_SHIFT,
  timeToDepletion,
  crostonSba,
} from '../holt-winters';

/** Deterministic pseudo-random generator (mulberry32). */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WEEK = [1.6, 1.2, 1.0, 0.9, 1.1, 0.7, 0.5]; // mean = 1

function seasonalSeries(n: number, base: number, noise: number, seed = 1): number[] {
  const r = rng(seed);
  return Array.from({ length: n }, (_, t) =>
    Math.max(0, base * WEEK[t % 7] + (r() - 0.5) * 2 * noise),
  );
}

describe('fitHoltWinters', () => {
  it('detects weekly seasonality and forecasts the pattern', () => {
    const y = seasonalSeries(90, 20, 1);
    const fit = fitHoltWinters(y);
    expect(fit.seasonalityUsed).toBe(true);
    expect(fit.seasonLength).toBe(7);

    const f = forecast(fit, 7);
    // Day 90 is phase 90 % 7 = 6 → forecast must track WEEK pattern
    for (let k = 0; k < 7; k++) {
      const truth = 20 * WEEK[(90 + k) % 7];
      expect(Math.abs(f[k] - truth)).toBeLessThan(truth * 0.2 + 1.5);
    }
  });

  it('keeps the level and the zeros of a warehouse closed at weekends', () => {
    const r = rng(5);
    const y = Array.from({ length: 90 }, (_, t) => (t % 7 >= 5 ? 0 : 14 + (r() - 0.5) * 4));
    const f = forecast(fitHoltWinters(y), 7); // day 90 is a Sunday
    expect(f[0]).toBeLessThan(0.5);
    expect(f[6]).toBeLessThan(0.5);
    for (const qty of f.slice(1, 6)) expect(Math.abs(qty - 14)).toBeLessThan(2);
  });

  it('forecasts a product shipped once a week in full, not cut to a part', () => {
    const y = Array.from({ length: 91 }, (_, t) => (t % 7 === 0 ? 70 : 0));
    const f = forecast(fitHoltWinters(y), 7);
    expect(f[0]).toBeCloseTo(70, 0);
    expect(f.slice(1).every((qty) => qty < 0.5)).toBe(true);
  });

  it('does not see a weekly pattern in a few chance sales', () => {
    const r = rng(11);
    const y = Array.from({ length: 90 }, () => (r() < 0.2 ? 3 : 0));
    expect(fitHoltWinters(y).seasonalityUsed).toBe(false);
  });

  it('does not use seasonality for a flat noisy series', () => {
    const r = rng(7);
    const y = Array.from({ length: 90 }, () => 10 + (r() - 0.5) * 4);
    const fit = fitHoltWinters(y);
    expect(fit.seasonalityUsed).toBe(false);
    expect(fit.alpha).toBeLessThan(0.5); // heavy smoothing for pure noise
    expect(forecast(fit, 3)[0]).toBeGreaterThan(8);
    expect(forecast(fit, 3)[0]).toBeLessThan(12);
  });

  it('adapts α upward after a level shift', () => {
    const y = [...Array(45).fill(5), ...Array(45).fill(30)];
    const fit = fitHoltWinters(y, { seasonLength: 1 });
    expect(fit.alpha).toBeGreaterThan(0.5);
    expect(forecast(fit, 1)[0]).toBeGreaterThan(25);
  });

  it('tunes α per series — different series yield different α', () => {
    const r = rng(3);
    const noisy = Array.from({ length: 90 }, () => 10 + (r() - 0.5) * 6);
    const shifted = [...Array(45).fill(5), ...Array(45).fill(30)];
    expect(fitHoltWinters(shifted, { seasonLength: 1 }).alpha).toBeGreaterThan(
      fitHoltWinters(noisy, { seasonLength: 1 }).alpha,
    );
  });

  it('respects the window (only the last N points influence the fit)', () => {
    const y = [...Array(200).fill(100), ...Array(90).fill(10)];
    const fit = fitHoltWinters(y, { window: 90, seasonLength: 1 });
    expect(fit.n).toBe(90);
    expect(forecast(fit, 1)[0]).toBeCloseTo(10, 0);
  });

  it('handles empty and tiny series', () => {
    expect(fitHoltWinters([]).level).toBe(0);
    const fit = fitHoltWinters([3, 4]);
    expect(Number.isFinite(forecast(fit, 5)[0])).toBe(true);
  });

  it('handles intermittent demand (many zeros) without NaN', () => {
    const y = Array.from({ length: 90 }, (_, t) => (t % 5 === 0 ? 8 : 0));
    const fit = fitHoltWinters(y);
    for (const v of forecast(fit, 14)) expect(Number.isFinite(v)).toBe(true);
  });
});

describe('timeToDepletion', () => {
  it('constant demand: stock / rate', () => {
    expect(timeToDepletion(100, Array(30).fill(10))).toBeCloseTo(10, 6);
    expect(timeToDepletion(25, Array(30).fill(10))).toBeCloseTo(2.5, 6);
  });

  it('returns 0 for zero stock and null beyond the horizon', () => {
    expect(timeToDepletion(0, [5, 5])).toBe(0);
    expect(timeToDepletion(1000, Array(10).fill(1))).toBeNull();
  });

  it('conservative estimate is shorter than the point estimate', () => {
    const f = Array(30).fill(10);
    const point = timeToDepletion(100, f)!;
    const safe = timeToDepletion(100, f, 4, 1.28)!;
    expect(safe).toBeLessThan(point);
  });

  it('follows the seasonal profile', () => {
    // Day 0 eats 30, day 1 the remaining 5 → depleted at t = 2
    const f = [30, 5, 5, 5, 5, 5, 5];
    expect(timeToDepletion(35, f)).toBeCloseTo(2, 6);
  });
});

describe('buildDailySeries', () => {
  it('fills gaps with zeros, oldest → newest', () => {
    const s = buildDailySeries(
      [
        { day: '2026-03-10', qty: 4 },
        { day: '2026-03-12', qty: 7 },
        { day: '2026-03-12', qty: 1 },
      ],
      '2026-03-12',
      4,
    );
    expect(s).toEqual([0, 4, 0, 8]);
  });
});

describe('observedPeriod', () => {
  const today = '2026-12-24';
  it('starts at the first record, leaves out today and tells silence from no data', () => {
    expect(observedPeriod(['2026-12-10', '2026-12-20', today], today, true)).toEqual({
      end: '2026-12-23',
      length: 14,
      idle: 0,
    });
    expect(observedPeriod(['2026-12-10', '2026-12-20'], today, false)).toEqual({
      end: '2026-12-20',
      length: 11,
      idle: 3,
    });
    expect(observedPeriod([], today, false)).toEqual({ end: today, length: 1, idle: 0 });
    expect(observedPeriod([today], today, true)).toEqual({ end: today, length: 1, idle: 0 });
  });
});

describe('the live forecast', () => {
  it('is plain smoothing for rare sales too: the numbers of the version before the experiment', () => {
    const day = (n: number, qty: (t: number) => number) =>
      Array.from({ length: n }, (_, t) => qty(t));
    const old: Array<[number[], number, number, number]> = [
      [day(90, (t) => ((t * 7) % 10 < 2 ? 5 : 0)), 0.02, 1.0193344377096514, 1.9608694779592444],
      [day(84, (t) => (t % 7 === 2 ? 20 : 0)), 0.05, 2.8571428571428554, 0],
      [day(90, (t) => (t >= 83 ? 10 : t % 8 ? 0 : 5)), 0.41, 9.769158636976965, 2.305525731665819],
      [
        day(90, (t) => ((t * t) % 11 < 3 ? 1 + (t % 5) : 0)),
        0.85,
        4.817375003304855,
        1.5368818002675848,
      ],
    ];
    for (const [y, alpha, level, sigma] of old) {
      const fit = fitHoltWinters(y);
      expect(fit.alpha).toBe(alpha);
      expect(fit.level).toBeCloseTo(level, 10);
      expect(fit.residualStd).toBeCloseTo(sigma, 10);
    }
  });
});

describe('rare sales (experiment)', () => {
  const rareFit = (y: number[]) => fitHoltWinters(y, { rareShift: RARE_SHIFT });
  const rare = (n: number, from = 0, to = n) =>
    Array.from({ length: n }, (_, t) => (t >= from && t < to && (t * 7) % 10 < 2 ? 5 : 0));

  it('forecasts the share of days with a sale times its usual size, whatever the last days were', () => {
    const y = rare(90); // 5 units on two days of ten
    expect(forecast(rareFit(y), 1)[0]).toBeGreaterThan(0.6);
    expect(forecast(rareFit(y), 1)[0]).toBeLessThan(1.5);
    expect(rareFit(y).residualStd).toBeGreaterThan(1.5); // the risk stays in the conservative estimate
  });

  it('fades when the sales stop, while Croston does not notice', () => {
    const stopped = rare(90, 0, 50);
    expect(forecast(rareFit(stopped), 1)[0]).toBeLessThan(0.25);
    expect(crostonSba(stopped)).toBeGreaterThan(0.7);
    expect(crostonSba([0, 0])).toBe(0);
  });

  /** The answer must be the one of plain smoothing: the slow rate is only for sales that have not changed. */
  const both = (y: number[]) =>
    [RARE_SHIFT, 0].map((rareShift) => {
      const fit = fitHoltWinters(y, { rareShift });
      return { perDay: forecast(fit, 1)[0], sigma: fit.residualStd };
    });

  it('notices from the first days that rare sales became daily', () => {
    for (let days = 1; days <= 40; days += 1) {
      const y = Array.from({ length: 90 }, (_, t) => (t >= 90 - days ? 10 : t % 8 === 0 ? 5 : 0));
      const [now, plain] = both(y);
      expect(now.perDay).toBeGreaterThanOrEqual(plain.perDay - 1e-9);
      if (days !== 7 && days !== 14) continue;
      expect(now.perDay).toBeGreaterThan(9.5);
      // 14 units in the cell: the task is due when it lasts less than 36 hours.
      const flat = Array<number>(60).fill(now.perDay);
      expect(timeToDepletion(14, flat, now.sigma, 1.2816)! * 24).toBeLessThan(36);
    }
  });

  it('does not bring back the demand of a daily product that is no longer sold', () => {
    for (const [sold, qty] of [
      [30, 10],
      [35, 100],
    ]) {
      for (let silent = 1; silent <= 90 - sold; silent += 1) {
        const y = [...Array<number>(sold).fill(qty), ...Array<number>(silent).fill(0)];
        const [now, plain] = both(y);
        expect(now.perDay).toBeLessThanOrEqual(plain.perDay + 1e-9);
      }
    }
    const gone = [...Array<number>(35).fill(100), ...Array<number>(55).fill(0)];
    expect(both(gone)[0].perDay).toBeCloseTo(0, 3);
  });

  it('does not take a new product sold every day for a rare one', () => {
    const fresh = [...Array<number>(70).fill(0), ...Array<number>(20).fill(10)];
    expect(forecast(rareFit(fresh), 1)[0]).toBeCloseTo(10, 0);
  });
});
