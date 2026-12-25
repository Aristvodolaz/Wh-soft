import { createHash } from 'crypto';
import { AppException } from '../../../../shared/exceptions/app.exception';

export interface PlannedMove {
  productId: string;
  fromCellId: string;
  toCellId: string;
  quantity: number;
}

export function planFingerprint(moves: PlannedMove[]): string {
  const body = moves
    .map((move) => `${move.productId}|${move.fromCellId}|${move.toCellId}|${move.quantity}`)
    .sort()
    .join('\n');
  return createHash('sha256').update(body).digest('hex');
}

/** Steps run one after another. A step into a cell that another product leaves only later is unsafe. */
export function hasMoveCycle(steps: PlannedMove[]): boolean {
  return steps.some((step, i) =>
    steps
      .slice(i + 1)
      .some((later) => later.fromCellId === step.toCellId && later.productId !== step.productId),
  );
}

export interface ChainPlan<T> {
  /** Order of work: every step enters a cell that is free by then. */
  steps: T[];
  /** Products of this chain that wait in a buffer cell, with that cell. */
  buffers: Map<string, string>;
  /** No buffer cell for a closed circle of swaps: nothing may be moved. */
  blocked: boolean;
}

/**
 * Splits a plan (each cell is left and entered at most once) into chains. A path starts at its free end.
 * A circle needs one product to wait in a buffer: the first one for which `takeBuffer` finds a cell.
 */
export function buildChains<T extends PlannedMove & { savedTravelM: number }>(
  moves: T[],
  takeBuffer: (move: T) => string | null,
): ChainPlan<T>[] {
  const bySource = new Map(moves.map((m) => [m.fromCellId, m]));
  const byTarget = new Map(moves.map((m) => [m.toCellId, m]));
  const used = new Set<T>();
  const follow = (first: T): T[] => {
    const steps: T[] = [];
    for (let m: T | undefined = first; m && !used.has(m); m = byTarget.get(m.fromCellId)) {
      used.add(m);
      steps.push(m);
    }
    return steps;
  };
  const paths = moves
    .filter((m) => !bySource.has(m.toCellId))
    .map((m) => ({ steps: follow(m), buffers: new Map<string, string>(), blocked: false }));
  const circles = moves
    .filter((m) => !used.has(m))
    .flatMap((start) => {
      const circle = follow(start);
      if (circle.length === 0) return [];
      // The lightest work first: this product is carried twice.
      for (const waiting of [...circle].sort((a, b) => a.quantity - b.quantity)) {
        const buffer = takeBuffer(waiting);
        if (!buffer) continue;
        const at = circle.indexOf(waiting);
        const others = [...circle.slice(at + 1), ...circle.slice(0, at)];
        const steps = [
          { ...waiting, toCellId: buffer, savedTravelM: 0 },
          ...others,
          { ...waiting, fromCellId: buffer },
        ] as T[];
        return [{ steps, buffers: new Map([[waiting.productId, buffer]]), blocked: false }];
      }
      return [{ steps: circle, buffers: new Map<string, string>(), blocked: true }];
    });
  return [...paths, ...circles];
}

export type ApplyDecision =
  | { action: 'preview'; planId: string }
  | { action: 'apply'; planId: string }
  | { action: 'repeat'; planId: string }
  | { action: 'stale'; planId: string }
  | { action: 'cycle'; planId: string };

/** Dry-run posts nothing. A stored plan posts once. A different fingerprint is stale. */
export function decideApply(input: {
  moves: PlannedMove[];
  dryRun: boolean;
  requestedPlanId?: string | null;
  alreadyApplied: boolean;
}): ApplyDecision {
  const planId = planFingerprint(input.moves);
  if (hasMoveCycle(input.moves)) return { action: 'cycle', planId };
  if (input.requestedPlanId && input.requestedPlanId !== planId) return { action: 'stale', planId };
  if (input.dryRun) return { action: 'preview', planId };
  if (input.alreadyApplied) return { action: 'repeat', planId };
  return { action: 'apply', planId };
}

/** Preview keeps the plan id and posts nothing. Confirm posts once when the id still matches. */
export function confirmPlan(input: {
  moves: PlannedMove[];
  confirm: boolean;
  requestedPlanId?: string | null;
  alreadyApplied: boolean;
}): ApplyDecision {
  return decideApply({
    moves: input.moves,
    dryRun: !input.confirm,
    requestedPlanId: input.requestedPlanId,
    alreadyApplied: input.alreadyApplied,
  });
}

export { runBounded } from '../../domain/slotting/slotting-engine';

export function assertApply(decision: ApplyDecision): void {
  if (decision.action === 'stale') throw AppException.conflict('Slotting plan is stale');
  if (decision.action === 'cycle')
    throw AppException.unprocessable('Slotting moves contain a cycle');
}

export interface BacktestPoint {
  predicted: number;
  actual: number;
}

/** Measured error on a fixed sample. This is not a savings claim. */
export function backtestForecast(points: BacktestPoint[]): {
  samples: number;
  meanAbsoluteError: number;
  note: string;
} {
  if (!points.length) {
    return { samples: 0, meanAbsoluteError: 0, note: 'no sample; no savings claimed' };
  }
  const total = points.reduce((sum, point) => sum + Math.abs(point.predicted - point.actual), 0);
  return {
    samples: points.length,
    meanAbsoluteError: total / points.length,
    note: 'measured error only; no savings claimed',
  };
}

export function forecastUncertainty(observationCount: number): {
  uncertain: boolean;
  reason: string | null;
} {
  if (observationCount < 5) {
    return { uncertain: true, reason: 'fewer than 5 completed observations' };
  }
  return { uncertain: false, reason: null };
}
