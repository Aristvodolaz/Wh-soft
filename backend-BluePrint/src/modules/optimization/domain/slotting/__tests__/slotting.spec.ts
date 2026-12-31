import { classifyAbcXyz, coefficientOfVariation, weeklyUnits } from '../abc-xyz';
import { hungarian } from '../hungarian';
import {
  SlotCell,
  SlotSku,
  cellDistance,
  planSlotting,
  validatePlacement,
  DEFAULT_LAYOUT,
} from '../slotting-engine';

function cell(
  id: string,
  aisle: string,
  bay: number,
  level: number,
  extra: Partial<SlotCell> = {},
): SlotCell {
  return {
    cellId: id,
    code: `${aisle}-${bay}-${level}`,
    aisle,
    bay: String(bay),
    level: String(level),
    maxWeightKg: 1000,
    maxVolumeM3: 10,
    size: { length: 100, width: 100, height: 100 },
    ...extra,
  };
}

function sku(id: string, picks: number, cellId: string, extra: Partial<SlotSku> = {}): SlotSku {
  return {
    productId: id,
    sku: id.toUpperCase(),
    picks,
    weeklyUnits: Array(12).fill(picks / 12),
    currentCellId: cellId,
    stockWeightKg: 10,
    stockVolumeM3: 0.1,
    unitWeightKg: 1,
    size: { length: 10, width: 10, height: 10, upright: false },
    ...extra,
  };
}

describe('hungarian', () => {
  it('finds the optimum on a known matrix', () => {
    const c = [
      [9, 2, 7, 8],
      [6, 4, 3, 7],
      [5, 8, 1, 8],
    ];
    const a = hungarian(c);
    const total = a.reduce((s, j, i) => s + c[i][j], 0);
    // brute-force check
    let best = Infinity;
    for (let x = 0; x < 4; x++)
      for (let y = 0; y < 4; y++)
        for (let z = 0; z < 4; z++) {
          if (x === y || y === z || x === z) continue;
          best = Math.min(best, c[0][x] + c[1][y] + c[2][z]);
        }
    expect(total).toBe(best);
  });

  it('matches brute force on random matrices', () => {
    let seed = 12345;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let trial = 0; trial < 20; trial++) {
      const n = 4,
        m = 6;
      const c = Array.from({ length: n }, () =>
        Array.from({ length: m }, () => Math.floor(rnd() * 50)),
      );
      const a = hungarian(c);
      const got = a.reduce((s, j, i) => s + c[i][j], 0);
      expect(new Set(a).size).toBe(n);
      const perm = (rows: number, used: number[]): number => {
        if (rows === n) return 0;
        let b = Infinity;
        for (let j = 0; j < m; j++)
          if (!used.includes(j)) b = Math.min(b, c[rows][j] + perm(rows + 1, [...used, j]));
        return b;
      };
      expect(got).toBe(perm(0, []));
    }
  });
});

describe('ABC/XYZ', () => {
  it('classifies by cumulative pick share and demand variability', () => {
    const skus = [
      { productId: 'a', sku: 'A', picks: 850, weeklyUnits: [10, 10, 10, 10] },
      { productId: 'b', sku: 'B', picks: 100, weeklyUnits: [2, 20, 2, 20] },
      { productId: 'c', sku: 'C', picks: 40, weeklyUnits: [0, 0, 0, 40] },
      { productId: 'd', sku: 'D', picks: 10, weeklyUnits: [1, 1, 1, 1] },
    ];
    const { items, matrix } = classifyAbcXyz(skus);
    const by = Object.fromEntries(items.map((i) => [i.item.productId, `${i.abc}${i.xyz}`]));
    expect(by.a).toBe('AX');
    expect(by.b).toBe('BY');
    expect(by.c).toBe('CZ');
    expect(matrix.A.X).toBe(1);
    expect(
      Object.values(matrix)
        .flatMap((r) => Object.values(r))
        .reduce((s, v) => s + v, 0),
    ).toBe(4);
  });

  it('puts the 6 oldest of 90 days on the scale of a week', () => {
    const steady = Array.from({ length: 90 }, (_, age) => ({
      week: Math.floor(age / 7),
      units: 2,
    }));
    expect(weeklyUnits(steady)).toEqual(Array(13).fill(14));
    expect(weeklyUnits([])).toEqual(Array(13).fill(0));
  });

  it('explains the class in numbers and says when there is no history', () => {
    const { items } = classifyAbcXyz([
      { productId: 'a', sku: 'A', picks: 90, weeklyUnits: [10, 10] },
      { productId: 'b', sku: 'B', picks: 10, weeklyUnits: [0, 4] },
      { productId: 'c', sku: 'C', picks: 0, weeklyUnits: [0, 0] },
    ]);
    const text = items.map((i) => i.reason.replace(/\u00a0/g, ' '));
    expect(text[0]).toBe(
      'Строк отбора: 90 (90 % всех), входит в первые 80 % отборов. Спрос по неделям колеблется на 0 % (X — до 50 %).',
    );
    expect(text[1]).toContain('входит в отборы от 80 % до 95 %');
    expect(text[2]).toBe('За 90 дней отгрузок не было. Класс CZ — до появления истории.');
  });

  it('cv of constant series is 0 and of zero series is Infinity', () => {
    expect(coefficientOfVariation([5, 5, 5])).toBe(0);
    expect(coefficientOfVariation([0, 0])).toBe(Infinity);
  });
});

describe('validatePlacement (two-level)', () => {
  const s = sku('p', 100, 'x', { stockWeightKg: 500, unitWeightKg: 20 });
  it('hard constraints block', () => {
    const v = validatePlacement(s, cell('c', 'A', 1, 1, { maxWeightKg: 100 }), 'A', 4);
    expect(v.hard.map((h) => h.code)).toContain('OVER_WEIGHT');
  });
  it('soft constraints only warn', () => {
    const v = validatePlacement(s, cell('c', 'A', 1, 4), 'A', 4);
    expect(v.hard).toHaveLength(0);
    expect(v.soft.map((h) => h.code)).toEqual(
      expect.arrayContaining(['HEAVY_ABOVE_WAIST', 'FAST_MOVER_OUTSIDE_GOLDEN_ZONE']),
    );
  });
});

describe('planSlotting', () => {
  // Aisles A..C, 4 bays; distance grows with aisle and bay
  const cells: SlotCell[] = [];
  for (const a of ['A', 'B', 'C'])
    for (let b = 1; b <= 4; b++) cells.push(cell(`${a}${b}`, a, b, 2));

  it('moves fast movers closer to the dock and reduces travel', () => {
    const skus = [
      sku('slow1', 5, 'A1'), // slow SKU sits in the best cell
      sku('slow2', 8, 'A2'),
      sku('fast', 900, 'C4'), // fast SKU sits in the worst cell
      sku('mid', 100, 'B3'),
    ];
    const plan = planSlotting({ skus, cells, minSavingsM: 1 });
    expect(plan.algorithm).toBe('HUNGARIAN');
    expect(plan.proposedTravelM).toBeLessThan(plan.baselineTravelM);
    expect(plan.reductionPct).toBeGreaterThan(30);
    const fast = plan.moves.find((m) => m.productId === 'fast')!;
    expect(
      cellDistance(cells.find((c) => c.cellId === fast.toCellId)!, DEFAULT_LAYOUT),
    ).toBeLessThan(cellDistance(cells.find((c) => c.cellId === 'C4')!, DEFAULT_LAYOUT));
    // every SKU gets a distinct cell
    const finalCells = skus.map(
      (s) => plan.moves.find((m) => m.productId === s.productId)?.toCellId ?? s.currentCellId,
    );
    expect(new Set(finalCells).size).toBe(skus.length);
  });

  it('is optimal: equals the rearrangement-inequality optimum when unconstrained', () => {
    const skus = [
      sku('s1', 10, 'C4'),
      sku('s2', 400, 'C3'),
      sku('s3', 50, 'C2'),
      sku('s4', 200, 'C1'),
    ];
    const plan = planSlotting({ skus, cells, minSavingsM: 0 });
    const sorted = [...cells].sort(
      (a, b) => cellDistance(a, DEFAULT_LAYOUT) - cellDistance(b, DEFAULT_LAYOUT),
    );
    const picks = skus.map((s) => s.picks).sort((a, b) => b - a);
    const optimum = picks.reduce(
      (sum, p, i) => sum + p * 2 * cellDistance(sorted[i], DEFAULT_LAYOUT),
      0,
    );
    expect(plan.proposedTravelM).toBeCloseTo(optimum, 1);
  });

  it('hard constraints block the ideal cell and are reported', () => {
    const tight = cells.map((c) => (c.cellId === 'A1' ? { ...c, maxWeightKg: 5 } : c));
    const skus = [sku('fast', 900, 'C4', { stockWeightKg: 200 }), sku('other', 1, 'B1')];
    const plan = planSlotting({ skus, cells: tight, minSavingsM: 1 });
    const fast = plan.moves.find((m) => m.productId === 'fast')!;
    expect(fast.toCellId).not.toBe('A1');
    expect(plan.blocked.find((b) => b.productId === 'fast')!.reasons[0].code).toBe('OVER_WEIGHT');
  });

  it('never sends heavy goods above the safe height', () => {
    const levels = cells.map((c) =>
      c.cellId === 'A1' ? { ...c, level: '4' } : { ...c, level: '2' },
    );
    const skus = [sku('fast', 900, 'C4', { unitWeightKg: 30 }), sku('o', 1, 'B1')];
    const plan = planSlotting({ skus, cells: levels, minSavingsM: 1 });
    const fast = plan.moves.find((m) => m.productId === 'fast')!;
    expect(fast.toCellId).toBe('A2');
    expect(fast.warnings).toEqual([]);
  });

  it.each([250, 0])(
    'brings heavy goods down even without demand (exact solver up to %i)',
    (exactLimit) => {
      const two = [cell('top', 'A', 1, 5), cell('low', 'C', 4, 1)];
      const plan = planSlotting({
        skus: [sku('safe', 0, 'top', { unitWeightKg: 40 })],
        cells: two,
        exactLimit,
      });
      expect(plan.moves).toEqual([
        expect.objectContaining({
          toCellId: 'low',
          reason: 'Тяжёлый товар переезжает на безопасную высоту; серебряная зона вместо бронзовой',
        }),
      ]);
    },
  );

  it('gives the golden shelves of a rack to the goods picked most often', () => {
    const rack = [1, 2, 3, 4, 5].map((level) => cell(`L${level}`, 'A', 1, level));
    const skus = [
      sku('rare', 10, 'L2'),
      sku('often', 400, 'L5'),
      sku('mid', 200, 'L4'),
      sku('none', 0, 'L3'),
    ];
    for (const exactLimit of [250, 0]) {
      const plan = planSlotting({ skus, cells: rack, exactLimit, minSavingsM: 1 });
      const often = plan.moves.find((m) => m.productId === 'often');
      // The greedy solver only fills free shelves: L1 is the best of them.
      expect(often?.toCellId).toMatch(exactLimit ? /L[23]/ : /L1/);
    }
    const zones = planSlotting({ skus, cells: rack }).classified.map((c) => [c.productId, c.zone]);
    expect(Object.fromEntries(zones)).toEqual({
      rare: 'GOLD',
      often: 'BRONZE',
      mid: 'SILVER',
      none: 'GOLD',
    });
  });

  it('keeps goods out of a cell they do not go into, and moves them out of one', () => {
    const long = { size: { length: 200, width: 30, height: 30, upright: false } };
    const wide = cells.map((c) =>
      c.cellId === 'B1' ? { ...c, size: { length: 250, width: 60, height: 60 } } : c,
    );
    const plan = planSlotting({ skus: [sku('pipe', 50, 'A1', long)], cells: wide });
    expect(plan.moves).toEqual([
      expect.objectContaining({
        toCellId: 'B1',
        reason: 'Товар 200×30×30 см не помещается в ячейку A-1-2: 100×100×100 см',
      }),
    ]);
    expect(plan.moves[0].savedTravelM).toBeLessThan(0);
    expect(planSlotting({ skus: [sku('pipe', 50, 'C4', long)], cells }).moves).toEqual([]);
  });

  it('warns about missing sizes but still plans', () => {
    const plan = planSlotting({ skus: [sku('fast', 900, 'C4', { size: null })], cells });
    expect(plan.moves[0].warnings).toEqual([
      {
        code: 'DIMENSIONS_UNKNOWN',
        message: 'Не указаны размеры товара: проверьте, что товар поместится',
      },
    ]);
  });

  it('does not relocate volatile (Z) SKUs for marginal gains', () => {
    const stable = sku('stable', 40, 'A2'); // X
    const volatile = sku('volatile', 40, 'A1', {
      weeklyUnits: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 120],
    }); // Z
    const plan = planSlotting({ skus: [stable, volatile], cells, minSavingsM: 40 });
    // swap would save only a little → below threshold for Z (2.5×)
    expect(plan.moves.find((m) => m.productId === 'volatile')).toBeUndefined();
  });

  it('falls back to greedy for large inputs and stays feasible', () => {
    const skus = [sku('a', 500, 'C4'), sku('b', 50, 'A1'), sku('c', 5, 'B2')];
    const plan = planSlotting({ skus, cells, exactLimit: 2, minSavingsM: 1 });
    expect(plan.algorithm).toBe('GREEDY');
    expect(plan.proposedTravelM).toBeLessThanOrEqual(plan.baselineTravelM);
    const finalCells = skus.map(
      (s) => plan.moves.find((m) => m.productId === s.productId)?.toCellId ?? s.currentCellId,
    );
    expect(new Set(finalCells).size).toBe(3);
  });

  it('returns no moves when size, CPU steps, or time is used up', () => {
    const skus = [sku('a', 10, 'A1'), sku('b', 20, 'C4')];
    const size = planSlotting({
      skus,
      cells,
      limits: { maxItems: 1, maxSteps: 1_000_000, maxMs: 2_000 },
    });
    expect(size.stopped).toBe('size');
    expect(size.moves).toEqual([]);
    expect(size.savedTravelM).toBe(0);
    const cpu = planSlotting({
      skus,
      cells,
      limits: { maxItems: 500, maxSteps: 1, maxMs: 2_000 },
    });
    expect(cpu.stopped).toBe('cpu');
    expect(cpu.moves).toEqual([]);
    const time = planSlotting({
      skus,
      cells,
      limits: { maxItems: 500, maxSteps: 1_000_000, maxMs: 5 },
      elapsedMs: 6,
    });
    expect(time.stopped).toBe('time');
    expect(time.reductionPct).toBe(0);
    expect(time.savedTravelM).toBe(0);
  });
});
