import { AppException } from '../../../../shared/exceptions/app.exception';
import {
  assertApply,
  buildChains,
  backtestForecast,
  confirmPlan,
  decideApply,
  forecastUncertainty,
  PlannedMove,
  runBounded,
} from './slotting-command';

const moves: PlannedMove[] = [{ productId: 'p1', fromCellId: 'a', toCellId: 'b', quantity: 4 }];

describe('slotting apply decision', () => {
  it('previews, applies once, and rejects a stale or cyclic plan', () => {
    const preview = decideApply({ moves, dryRun: true, alreadyApplied: false });
    expect(preview.action).toBe('preview');
    const first = decideApply({
      moves,
      dryRun: false,
      alreadyApplied: false,
      requestedPlanId: preview.planId,
    });
    expect(first.action).toBe('apply');
    const again = decideApply({
      moves,
      dryRun: false,
      alreadyApplied: true,
      requestedPlanId: preview.planId,
    });
    expect(again.action).toBe('repeat');
    const stale = decideApply({
      moves,
      dryRun: false,
      alreadyApplied: false,
      requestedPlanId: 'old',
    });
    expect(stale.action).toBe('stale');
    expect(() => assertApply(stale)).toThrow(AppException);
    const cycle = decideApply({
      moves: [
        { productId: 'p1', fromCellId: 'a', toCellId: 'b', quantity: 1 },
        { productId: 'p2', fromCellId: 'b', toCellId: 'a', quantity: 1 },
      ],
      dryRun: false,
      alreadyApplied: false,
    });
    expect(cycle.action).toBe('cycle');
  });

  it('confirms a matching plan, previews without posting, repeats, and rejects a stale id', () => {
    const preview = confirmPlan({ moves, confirm: false, alreadyApplied: false });
    expect(preview.action).toBe('preview');
    const confirmed = confirmPlan({
      moves,
      confirm: true,
      alreadyApplied: false,
      requestedPlanId: preview.planId,
    });
    expect(confirmed.action).toBe('apply');
    expect(confirmed.planId).toBe(preview.planId);
    const again = confirmPlan({
      moves,
      confirm: true,
      alreadyApplied: true,
      requestedPlanId: preview.planId,
    });
    expect(again.action).toBe('repeat');
    const stale = confirmPlan({
      moves,
      confirm: true,
      alreadyApplied: false,
      requestedPlanId: 'old',
    });
    expect(stale.action).toBe('stale');
    expect(() => assertApply(stale)).toThrow(AppException);
  });
});

describe('buildChains', () => {
  const move = (n: number, from: string, to: string) => ({
    productId: `p${n}`,
    fromCellId: from,
    toCellId: to,
    quantity: n + 1,
    savedTravelM: 1,
  });

  it('orders any relocation so that every step enters an empty cell and every product arrives', () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let trial = 0; trial < 200; trial += 1) {
      const size = 2 + random(8);
      const cells = Array.from({ length: size + random(4) }, (_, i) => `c${i}`);
      const targets = [...cells];
      for (let i = targets.length - 1; i > 0; i -= 1) {
        const j = random(i + 1);
        [targets[i], targets[j]] = [targets[j], targets[i]];
      }
      const moves = cells
        .slice(0, size)
        .map((from, i) => move(i, from, targets[i]))
        .filter((m) => m.fromCellId !== m.toCellId);
      const at = new Map(cells.slice(0, size).map((cell, i) => [cell, `p${i}`]));
      let next = 0;
      const chains = buildChains(moves, () => `buffer${next++}`);
      expect(new Set(chains.flatMap((c) => c.steps.map((s) => s.productId))).size).toBe(
        moves.length,
      );
      for (const step of chains.flatMap((c) => c.steps)) {
        expect(at.get(step.fromCellId)).toBe(step.productId);
        expect(at.has(step.toCellId)).toBe(false);
        at.delete(step.fromCellId);
        at.set(step.toCellId, step.productId);
      }
      for (const m of moves) expect(at.get(m.toCellId)).toBe(m.productId);
      expect(
        confirmPlan({ moves: chains.flatMap((c) => c.steps), confirm: true, alreadyApplied: false })
          .action,
      ).toBe('apply');
    }
  });

  it('carries the lightest product twice, and blocks the circle when no buffer fits', () => {
    const swap = [move(5, 'a', 'b'), move(1, 'b', 'a')];
    const [chain] = buildChains(swap, () => 'x');
    expect(chain.steps.map((s) => `${s.productId}:${s.fromCellId}>${s.toCellId}`)).toEqual([
      'p1:b>x',
      'p5:a>b',
      'p1:x>a',
    ]);
    expect(chain.steps.map((s) => s.savedTravelM)).toEqual([0, 1, 1]);
    expect(buildChains(swap, () => null)).toEqual([expect.objectContaining({ blocked: true })]);
  });
});

describe('optimization budget', () => {
  it('stops when size, CPU steps, or time is used up', () => {
    expect(
      runBounded({
        itemCount: 10,
        stepsPerItem: 1,
        maxItems: 3,
        maxSteps: 100,
        maxMs: 1_000,
        elapsedMs: () => 0,
      }),
    ).toEqual({ completed: 3, stopped: 'size' });
    expect(
      runBounded({
        itemCount: 10,
        stepsPerItem: 4,
        maxItems: 100,
        maxSteps: 7,
        maxMs: 1_000,
        elapsedMs: () => 0,
      }),
    ).toEqual({ completed: 1, stopped: 'cpu' });
    expect(
      runBounded({
        itemCount: 10,
        stepsPerItem: 1,
        maxItems: 100,
        maxSteps: 100,
        maxMs: 5,
        elapsedMs: (index) => (index === 0 ? 0 : 6),
      }),
    ).toEqual({ completed: 1, stopped: 'time' });
  });
});

describe('forecast backtest', () => {
  it('reports measured error and does not claim savings', () => {
    const result = backtestForecast([
      { predicted: 10, actual: 8 },
      { predicted: 4, actual: 7 },
    ]);
    expect(result.samples).toBe(2);
    expect(result.meanAbsoluteError).toBe(2.5);
    expect(result.note).toBe('measured error only; no savings claimed');
    expect(forecastUncertainty(2)).toEqual({
      uncertain: true,
      reason: 'fewer than 5 completed observations',
    });
    expect(forecastUncertainty(5).uncertain).toBe(false);
  });
});
