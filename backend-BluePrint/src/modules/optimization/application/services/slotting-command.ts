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

export function hasMoveCycle(moves: Array<{ fromCellId: string; toCellId: string }>): boolean {
  const next = new Map<string, string[]>();
  for (const move of moves) {
    const list = next.get(move.fromCellId) ?? [];
    list.push(move.toCellId);
    next.set(move.fromCellId, list);
  }
  const color = new Map<string, number>();
  const visit = (node: string): boolean => {
    const state = color.get(node) ?? 0;
    if (state === 1) return true;
    if (state === 2) return false;
    color.set(node, 1);
    for (const target of next.get(node) ?? []) if (visit(target)) return true;
    color.set(node, 2);
    return false;
  };
  for (const node of next.keys()) if (visit(node)) return true;
  return false;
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
