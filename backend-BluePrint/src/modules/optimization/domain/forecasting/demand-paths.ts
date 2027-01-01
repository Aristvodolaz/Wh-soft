/**
 * An experiment, used only by the accuracy check: many possible futures instead of one average day. A future day is the
 * forecast of that day times how far a random training day was from its usual level. Nothing here is tuned: 200 futures,
 * all training days, and the same 90 % caution as the live forecast.
 */
const PATHS = 200;
const CAUTION = 0.1;
/** As in the live forecast: a weekday below this share of the usual demand is a day off. */
const DAY_OFF = 0.05;
const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);

/** Middle of the times weighted by 1/time: the answer with the smallest expected |p − f| / f. It leans early. */
export function leastRelativeError(sorted: ArrayLike<number>): number {
  let half = 0;
  for (let i = 0; i < sorted.length; i += 1) half += 1 / sorted[i] / 2;
  let at = 0;
  for (let seen = 1 / sorted[0]; seen < half && at < sorted.length - 1; seen += 1 / sorted[at])
    at += 1;
  return sorted[at];
}

/**
 * For every stock, smallest first: the expected time to zero, and the time by which one future of ten has emptied the
 * cell. Inside a day the demand is even, as in timeToDepletion; the two are not one function because this is a hot loop.
 */
export function pathTimes(
  series: number[],
  seasonal: boolean,
  daily: number[],
  stocks: number[],
  random: () => number,
): Array<{ expected: number; safe: number }> {
  const usual = mean(series);
  const level = Array.from({ length: seasonal ? 7 : 1 }, (_, k) =>
    seasonal ? mean(series.filter((_v, i) => i % 7 === k)) : usual,
  );
  const ratios = series.flatMap((qty, i) => {
    const same = level[i % level.length];
    return same > DAY_OFF * usual ? [qty / same] : [];
  });
  const times = stocks.map(() => new Float64Array(PATHS).fill(daily.length));
  for (let path = 0; path < PATHS; path += 1) {
    let sold = 0;
    for (let i = 0, next = 0; i < daily.length && next < stocks.length; i += 1) {
      const qty = daily[i] * (ratios[Math.floor(random() * ratios.length)] ?? 0);
      for (; next < stocks.length && sold + qty >= stocks[next]; next += 1) {
        times[next][path] = i + (stocks[next] - sold) / qty;
      }
      sold += qty;
    }
  }
  return times.map((t) => {
    t.sort();
    return { expected: leastRelativeError(t), safe: t[Math.ceil(PATHS * CAUTION) - 1] };
  });
}
