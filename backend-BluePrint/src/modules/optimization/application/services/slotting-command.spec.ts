import { AppException } from '../../../../shared/exceptions/app.exception';
import {
  assertApply,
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
