import { classifyDemand, ANALYSIS_WEEKS, ProductDemand } from './abc-xyz';

const flat = (q: number): number[] => Array(ANALYSIS_WEEKS).fill(q);
const product = (id: string, weekly: number[]): ProductDemand => ({
  productId: id,
  name: id,
  sku: id,
  weekly,
});

describe('classifyDemand', () => {
  it('ignores products without outbound in the window', () => {
    const result = classifyDemand([product('a', flat(0)), product('b', flat(1))]);
    expect(result.items.map((i) => i.productId)).toEqual(['b']);
  });

  it('gives A to the top product and B/C by running share', () => {
    // totals: 70, 20, 10 -> shares before: 0, 0.70, 0.90 -> A, A (0.70 < 0.8), B (0.90 < 0.95)
    const result = classifyDemand([
      product('x', [70, ...Array(ANALYSIS_WEEKS - 1).fill(0)]),
      product('y', [20, ...Array(ANALYSIS_WEEKS - 1).fill(0)]),
      product('z', [10, ...Array(ANALYSIS_WEEKS - 1).fill(0)]),
    ]);
    expect(result.items.map((i) => [i.productId, i.abc])).toEqual([
      ['x', 'A'],
      ['y', 'A'],
      ['z', 'B'],
    ]);
    expect(result.counts).toEqual({ A: 2, B: 1, C: 0 });
  });

  it('marks a steady product X and a spiky one Z (zero weeks count)', () => {
    const steady = classifyDemand([product('s', flat(5))]).items[0];
    expect(steady.cv).toBe(0);
    expect(steady.xyz).toBe('X');

    const spiky = classifyDemand([product('p', [60, ...Array(ANALYSIS_WEEKS - 1).fill(0)])])
      .items[0];
    expect(spiky.xyz).toBe('Z');
    expect(spiky.weeklyAverage).toBe(5);
  });

  it('puts a middling variation into Y', () => {
    // mean 10, stddev sqrt(32/12) ~ 1.63 -> cv 0.16, between 0.10 and 0.25
    const weekly = [14, 6, ...Array(ANALYSIS_WEEKS - 2).fill(10)];
    const item = classifyDemand([product('m', weekly)]).items[0];
    expect(item.cv).toBe(0.16);
    expect(item.xyz).toBe('Y');
  });

  it('returns an empty, valid result when nothing moved', () => {
    const result = classifyDemand([]);
    expect(result).toMatchObject({ total: 0, items: [], counts: { A: 0, B: 0, C: 0 } });
  });
});
