import {
  AbcClass,
  AbcXyzMatrix,
  AbcXyzThresholds,
  Classified,
  DEFAULT_THRESHOLDS,
  SkuDemand,
  XyzClass,
  classifyAbcXyz,
} from './abc-xyz';
import { ProductSize, Size, sizeRefusal } from '../../../inventory/domain/cell-fit';
import { hungarian } from './hungarian';

// ── Types ───────────────────────────────────────────────────────────────────────

const METRES = new Intl.NumberFormat('ru-RU');

export interface SlotCell {
  cellId: string;
  code: string;
  aisle: string | null;
  bay: string | null;
  level: string | null;
  maxWeightKg: number | null;
  maxVolumeM3: number | null;
  /** Inner size, cm. */
  size: Size | null;
}

export interface SlotSku extends SkuDemand {
  currentCellId: string;
  /** Total weight / volume of the stock that sits in the pick cell (what must fit). */
  stockWeightKg: number | null;
  stockVolumeM3: number | null;
  /** Weight of one unit — drives ergonomics (lifting) rules. */
  unitWeightKg: number | null;
  /** Size of one unit, cm. */
  size: ProductSize | null;
  /** Why the goods must stay where they are now (reserved, already moving); they still count in ABC. */
  fixed?: string;
}

export interface LayoutParams {
  /** Distance between neighbouring aisles, m. */
  aisleSpacing: number;
  /** Length of one bay along the aisle, m. */
  bayLength: number;
}

export interface ErgonomicRules {
  /** Units heavier than this should not be stored above `maxHeavyLevel`. */
  heavyKg: number;
  maxHeavyLevel: number;
  /** Levels considered the “golden zone” for fast movers (inclusive). */
  goldenFrom: number;
  goldenTo: number;
}

/** By the height of the shelf: gold is easy to reach, silver is one level away from it, bronze is the rest. */
export type ErgoZone = 'GOLD' | 'SILVER' | 'BRONZE';

export interface Violation {
  code: string;
  message: string;
}

export interface PlacementCheck {
  /** Hard constraints — a violation BLOCKS the assignment. */
  hard: Violation[];
  /** Soft constraints — a violation only produces a warning. */
  soft: Violation[];
}

export interface SlottingMove {
  productId: string;
  sku: string;
  abc: AbcClass;
  xyz: XyzClass;
  fromCellId: string;
  toCellId: string;
  fromCode: string;
  toCode: string;
  picks: number;
  /** Travel saved inside the observation window, metres. Below zero when the move is made for another reason. */
  savedTravelM: number;
  /** What the choice was made by: saved travel plus the easier shelf and the corrected placement, metres. */
  gainM: number;
  reason: string;
  warnings: Violation[];
}

export interface BlockedCandidate {
  productId: string;
  sku: string;
  idealCellId: string;
  idealCode: string;
  reasons: Violation[];
}

export interface SlottingPlan {
  algorithm: 'HUNGARIAN' | 'GREEDY';
  matrix: AbcXyzMatrix;
  classified: Array<{
    productId: string;
    sku: string;
    abc: AbcClass;
    xyz: XyzClass;
    cv: number | null;
    picks: number;
    reason: string;
    /** Null: the goods lie in a cell that is not planned. */
    zone: ErgoZone | null;
    /** What is wrong with the place where the goods lie now. */
    warnings: Violation[];
  }>;
  baselineTravelM: number;
  proposedTravelM: number;
  savedTravelM: number;
  reductionPct: number;
  moves: SlottingMove[];
  /** SKUs whose ideal (nearest) cell was refused by a hard constraint. */
  blocked: BlockedCandidate[];
  skippedSkus: Array<{ productId: string; sku: string; reason: string }>;
  /** Set when the solver stops before assignment. Travel figures stay zero. */
  stopped?: 'size' | 'cpu' | 'time' | null;
}

export interface SlottingInput {
  skus: SlotSku[];
  cells: SlotCell[];
  layout?: Partial<LayoutParams>;
  rules?: Partial<ErgonomicRules>;
  thresholds?: Partial<AbcXyzThresholds>;
  /** Minimum travel saving (m/window) to justify relocating an X-class SKU. */
  minSavingsM?: number;
  /** Max SKUs for exact (Hungarian) solving; above this the greedy fallback runs. */
  exactLimit?: number;
  /** Caps the assignment. Past the cap the solver returns no moves and no travel change. */
  limits?: { maxItems: number; maxSteps: number; maxMs: number };
  /** Time already spent before this call, milliseconds. */
  elapsedMs?: number;
}

/** The business plan promises 5 000 SKUs; the solver blocks the process, so there is a limit. */
export const DEFAULT_RUN_LIMITS = { maxItems: 5_000, maxSteps: 50_000_000, maxMs: 2_000 };

/** Stops before the next item once size, time, or CPU steps are used up. */
export function runBounded(input: {
  itemCount: number;
  stepsPerItem: number;
  maxItems: number;
  maxSteps: number;
  maxMs: number;
  elapsedMs: (index: number) => number;
}): { completed: number; stopped: 'size' | 'cpu' | 'time' | null } {
  let steps = 0;
  for (let index = 0; index < input.itemCount; index += 1) {
    if (index >= input.maxItems) return { completed: index, stopped: 'size' };
    if (input.elapsedMs(index) > input.maxMs) return { completed: index, stopped: 'time' };
    if (steps + input.stepsPerItem > input.maxSteps) return { completed: index, stopped: 'cpu' };
    steps += input.stepsPerItem;
  }
  return { completed: input.itemCount, stopped: null };
}

export const DEFAULT_LAYOUT: LayoutParams = { aisleSpacing: 3, bayLength: 1.2 };
export const DEFAULT_RULES: ErgonomicRules = {
  heavyKg: 15,
  maxHeavyLevel: 2,
  goldenFrom: 2,
  goldenTo: 3,
};

/** Relocating volatile SKUs is costlier/riskier → require a proportionally bigger saving. */
const XYZ_HYSTERESIS: Record<XyzClass, number> = { X: 1, Y: 1.5, Z: 2.5 };
const FORBIDDEN = 1e9;
/** Reaching up or bending down for one pick, as metres of walking. An assumption of the model, not a measurement. */
const ZONE_EFFORT: Record<ErgoZone, number> = { GOLD: 0, SILVER: 2, BRONZE: 5 };
/** Goods that must not lie where they are (too heavy for the height, too big or heavy for the cell) move first. */
const MISPLACED = 1000;
const ZONE_NAME: Record<ErgoZone, [is: string, insteadOf: string]> = {
  GOLD: ['золотая', 'золотой'],
  SILVER: ['серебряная', 'серебряной'],
  BRONZE: ['бронзовая', 'бронзовой'],
};

// ── Geometry ────────────────────────────────────────────────────────────────────

function ordinal(value: string | null, fallback: number): number {
  if (!value) return fallback;
  const v = value.trim();
  if (/^[A-Za-z]$/.test(v)) return v.toUpperCase().charCodeAt(0) - 65;
  const n = parseInt(v.replace(/\D/g, ''), 10);
  return Number.isNaN(n) ? fallback : n;
}

/**
 * One-way walking distance from the dock (0,0) to the cell, rectilinear:
 * along the cross-aisle to the aisle, then up the aisle to the bay.
 */
export function cellDistance(cell: SlotCell, layout: LayoutParams): number {
  const aisle = ordinal(cell.aisle, 0);
  const bay = Math.max(ordinal(cell.bay, 1), 1);
  return aisle * layout.aisleSpacing + (bay - 0.5) * layout.bayLength;
}

export function cellLevel(cell: SlotCell): number {
  return Math.max(ordinal(cell.level, 1), 1);
}

/** With one or two levels every shelf is within reach. */
export function cellZone(cell: SlotCell, maxLevel: number, rules: ErgonomicRules): ErgoZone {
  const level = cellLevel(cell);
  const away = Math.max(rules.goldenFrom - level, level - rules.goldenTo, 0);
  if (maxLevel < 3 || away === 0) return 'GOLD';
  return away === 1 ? 'SILVER' : 'BRONZE';
}

// ── Two-level validation ────────────────────────────────────────────────────────

export function validatePlacement(
  sku: SlotSku,
  cell: SlotCell,
  abc: AbcClass,
  maxLevel: number,
  rules: ErgonomicRules = DEFAULT_RULES,
): PlacementCheck {
  const hard: Violation[] = [];
  const soft: Violation[] = [];

  // Level 1 — hard (physical) constraints
  if (
    cell.maxWeightKg != null &&
    sku.stockWeightKg != null &&
    sku.stockWeightKg > cell.maxWeightKg
  ) {
    hard.push({
      code: 'OVER_WEIGHT',
      message: `Вес запаса ${sku.stockWeightKg} кг больше допустимого для ячейки: ${cell.maxWeightKg} кг`,
    });
  }
  if (
    cell.maxVolumeM3 != null &&
    sku.stockVolumeM3 != null &&
    sku.stockVolumeM3 > cell.maxVolumeM3
  ) {
    hard.push({
      code: 'OVER_VOLUME',
      message: `Объём запаса ${sku.stockVolumeM3} м³ больше объёма ячейки: ${cell.maxVolumeM3} м³`,
    });
  }

  const tooBig = sizeRefusal(sku.size, cell.size, cell.code);
  if (tooBig) hard.push({ code: 'TOO_BIG', message: tooBig });

  // Level 2 — soft (ergonomic) constraints
  if (!sku.size || !cell.size) {
    const missing = [!sku.size && 'товара', !cell.size && 'ячейки'].filter(Boolean).join(' и ');
    soft.push({
      code: 'DIMENSIONS_UNKNOWN',
      message: `Не указаны размеры ${missing}: проверьте, что товар поместится`,
    });
  }
  if (
    (cell.maxWeightKg != null && sku.stockWeightKg == null) ||
    (cell.maxVolumeM3 != null && sku.stockVolumeM3 == null)
  ) {
    soft.push({
      code: 'SIZE_UNKNOWN',
      message: 'У товара не указан вес или объём, а ячейка их ограничивает: проверьте вручную',
    });
  }
  const level = cellLevel(cell);
  if (sku.unitWeightKg != null && sku.unitWeightKg > rules.heavyKg && level > rules.maxHeavyLevel) {
    soft.push({
      code: 'HEAVY_ABOVE_WAIST',
      message: `Единица весит ${sku.unitWeightKg} кг, а ярус ${level} выше допустимого для тяжёлых: ${rules.maxHeavyLevel}`,
    });
  }
  if (abc === 'A' && cellZone(cell, maxLevel, rules) !== 'GOLD') {
    soft.push({
      code: 'FAST_MOVER_OUTSIDE_GOLDEN_ZONE',
      message: `Ходовой товар на ярусе ${level}, удобные ярусы: ${rules.goldenFrom}–${rules.goldenTo}`,
    });
  }
  return { hard, soft };
}

/** The plan never sends goods where the database refuses them or where lifting them is not safe. */
export const canPlanInto = (check: PlacementCheck): boolean =>
  !check.hard.length && !check.soft.some((v) => v.code === 'HEAVY_ABOVE_WAIST');

// ── Planner ─────────────────────────────────────────────────────────────────────

export function planSlotting(input: SlottingInput): SlottingPlan {
  const layout = { ...DEFAULT_LAYOUT, ...input.layout };
  const rules = { ...DEFAULT_RULES, ...input.rules };
  const thresholds = { ...DEFAULT_THRESHOLDS, ...input.thresholds };
  const minSavings = input.minSavingsM ?? 10;
  const exactLimit = input.exactLimit ?? 250;

  const cellById = new Map(input.cells.map((c) => [c.cellId, c]));
  const skipped: SlottingPlan['skippedSkus'] = [];
  for (const s of input.skus) {
    const planned = cellById.has(s.currentCellId);
    if (!planned || s.fixed)
      skipped.push({
        productId: s.productId,
        sku: s.sku,
        reason: s.fixed ?? 'Товар лежит вне зоны хранения',
      });
  }

  // Every product with stock counts in ABC, also one whose cell is not planned.
  const { items: all, matrix } = classifyAbcXyz(input.skus, thresholds);
  const classified = all.filter((c) => cellById.has(c.item.currentCellId));
  const maxLevel = input.cells.reduce((m, c) => Math.max(m, cellLevel(c)), 1);
  const dist = new Map(input.cells.map((c) => [c.cellId, cellDistance(c, layout)]));
  const travel = (picks: number, cellId: string): number => picks * 2 * (dist.get(cellId) ?? 0);

  const zones = new Map(input.cells.map((c) => [c.cellId, cellZone(c, maxLevel, rules)]));
  /** Work of one pick from the cell, metres. The same for every product, so it also ranks the cells. */
  const effort = (cellId: string): number =>
    2 * dist.get(cellId)! + ZONE_EFFORT[zones.get(cellId)!];

  const n = classified.length;
  const cells = input.cells;
  const limits = input.limits ?? DEFAULT_RUN_LIMITS;
  const bounded = runBounded({
    itemCount: n,
    stepsPerItem: Math.max(cells.length, 1),
    maxItems: limits.maxItems,
    maxSteps: limits.maxSteps,
    maxMs: limits.maxMs,
    elapsedMs: () => input.elapsedMs ?? 0,
  });
  if (bounded.stopped) {
    return {
      algorithm: 'GREEDY',
      matrix,
      classified: [],
      baselineTravelM: 0,
      proposedTravelM: 0,
      savedTravelM: 0,
      reductionPct: 0,
      moves: [],
      blocked: [],
      skippedSkus: skipped,
      stopped: bounded.stopped,
    };
  }
  const exact = n <= exactLimit && n <= cells.length;

  // check[i][j] cached lazily
  const checks = new Map<string, PlacementCheck>();
  const check = (i: number, cellIdx: number): PlacementCheck => {
    const key = `${i}:${cellIdx}`;
    let c = checks.get(key);
    if (!c) {
      c = validatePlacement(classified[i].item, cells[cellIdx], classified[i].abc, maxLevel, rules);
      checks.set(key, c);
    }
    return c;
  };
  const cellIndex = new Map(cells.map((c, idx) => [c.cellId, idx]));
  const currentIdx = classified.map((c) => cellIndex.get(c.item.currentCellId)!);
  const misplaced = currentIdx.map((j, i) => !canPlanInto(check(i, j)));

  let assignment: number[];

  if (exact && n > 0) {
    const cost: number[][] = classified.map((c, i) =>
      cells.map((cell, j) => {
        const work = c.item.picks * effort(cell.cellId);
        if (j === currentIdx[i]) return work + (misplaced[i] ? MISPLACED : 0); // reality is always allowed
        if (c.item.fixed || !canPlanInto(check(i, j))) return FORBIDDEN;
        // Relocation has a price (labour + risk); volatile SKUs pay more. A move therefore
        // happens only if its travel saving beats that price — ties never cause churn.
        const price = Math.max(minSavings, 1e-3) * XYZ_HYSTERESIS[c.xyz];
        return work + price;
      }),
    );
    assignment = hungarian(cost);
  } else {
    // Greedy: highest-demand first, nearest feasible free cell. Cells that are the
    // current location of a not-yet-processed SKU stay reserved so every SKU keeps a fallback.
    assignment = new Array(n).fill(-1);
    const byDistance = cells
      .map((_, j) => j)
      .sort((a, b) => effort(cells[a].cellId) - effort(cells[b].cellId));
    const rank = new Array<number>(cells.length);
    byDistance.forEach((j, at) => (rank[j] = at));
    const owned = new Set(currentIdx);
    // Cells nobody holds, nearest first. Only these are searched: a full warehouse has few of them.
    const free = byDistance.filter((j) => !owned.has(j));
    // `classified` is already sorted by picks desc
    for (let i = 0; i < n; i++) {
      const own = currentIdx[i];
      // Misplaced goods take the best allowed cell, even one that is farther.
      const worst = misplaced[i] ? Infinity : rank[own];
      let at = -1;
      if (!classified[i].item.fixed)
        at = free.findIndex((j) => rank[j] > worst || canPlanInto(check(i, j)));
      if (at < 0 || rank[free[at]] > worst) {
        assignment[i] = own;
        continue;
      }
      assignment[i] = free[at];
      free.splice(at, 1);
      const back = free.findIndex((j) => rank[j] > rank[own]); // vacated → available to the lower-priority SKUs
      free.splice(back < 0 ? free.length : back, 0, own);
    }
  }

  // Hysteresis: drop relocations whose saving does not justify the move (esp. for Y/Z SKUs).
  const occupant = new Map<number, number>();
  assignment.forEach((j, i) => occupant.set(j, i));
  const saving = (i: number): number =>
    classified[i].item.picks *
      (effort(cells[currentIdx[i]].cellId) - effort(cells[assignment[i]].cellId)) +
    (misplaced[i] ? MISPLACED : 0);
  let changed = true;
  while (changed) {
    changed = false;
    const candidates = assignment
      .map((j, i) => ({ i, j }))
      .filter(({ i, j }) => j !== currentIdx[i])
      .sort((a, b) => saving(a.i) - saving(b.i));
    for (const { i, j } of candidates) {
      const need = minSavings * XYZ_HYSTERESIS[classified[i].xyz];
      if (saving(i) >= need) continue;
      const back = currentIdx[i];
      if (occupant.has(back) && occupant.get(back) !== i) continue; // someone moved in
      occupant.delete(j);
      assignment[i] = back;
      occupant.set(back, i);
      changed = true;
    }
  }

  const moveReason = (i: number, from: SlotCell, to: SlotCell): string => {
    const now = check(i, currentIdx[i]);
    const closer = dist.get(from.cellId)! - dist.get(to.cellId)!;
    const [was, will] = [zones.get(from.cellId)!, zones.get(to.cellId)!];
    const parts = [
      now.hard[0]?.message ?? (misplaced[i] && 'тяжёлый товар переезжает на безопасную высоту'),
      closer > 0 &&
        classified[i].item.picks > 0 &&
        `ближе к отгрузке на ${METRES.format(round(closer))} м`,
      ZONE_EFFORT[will] < ZONE_EFFORT[was] &&
        `${ZONE_NAME[will][0]} зона вместо ${ZONE_NAME[was][1]}`,
    ].filter(Boolean);
    const text = parts.join('; ') || 'освобождает ячейку для более ходового товара';
    return text[0].toUpperCase() + text.slice(1);
  };

  // Build the report
  const moves: SlottingMove[] = [];
  let baseline = 0;
  let proposed = 0;
  const blocked: BlockedCandidate[] = [];
  let ideal = -1;
  for (let j = 0; j < cells.length; j++) {
    if (ideal === -1 || effort(cells[j].cellId) < effort(cells[ideal].cellId)) ideal = j;
  }
  classified.forEach((c, i) => {
    const from = cells[currentIdx[i]];
    const to = cells[assignment[i]];
    baseline += travel(c.item.picks, from.cellId);
    proposed += travel(c.item.picks, to.cellId);

    if (assignment[i] !== currentIdx[i]) {
      moves.push({
        productId: c.item.productId,
        sku: c.item.sku,
        abc: c.abc,
        xyz: c.xyz,
        fromCellId: from.cellId,
        toCellId: to.cellId,
        fromCode: from.code,
        toCode: to.code,
        picks: c.item.picks,
        savedTravelM: round(travel(c.item.picks, from.cellId) - travel(c.item.picks, to.cellId)),
        gainM: round(saving(i)),
        reason: moveReason(i, from, to),
        warnings: check(i, assignment[i]).soft,
      });
    }

    // Which SKUs were stopped by a hard constraint from taking their ideal cell?
    if (c.item.picks > 0) {
      if (ideal !== -1 && effort(cells[ideal].cellId) < effort(to.cellId)) {
        const v = check(i, ideal);
        if (v.hard.length) {
          blocked.push({
            productId: c.item.productId,
            sku: c.item.sku,
            idealCellId: cells[ideal].cellId,
            idealCode: cells[ideal].code,
            reasons: v.hard,
          });
        }
      }
    }
  });

  moves.sort((a, b) => b.gainM - a.gainM);
  return {
    algorithm: exact ? 'HUNGARIAN' : 'GREEDY',
    matrix,
    classified: all.map((c: Classified<SlotSku>) => {
      const cell = cellById.get(c.item.currentCellId);
      const now = cell && validatePlacement(c.item, cell, c.abc, maxLevel, rules);
      return {
        productId: c.item.productId,
        sku: c.item.sku,
        abc: c.abc,
        xyz: c.xyz,
        cv: Number.isFinite(c.cv) ? round(c.cv) : null,
        picks: c.item.picks,
        reason: c.reason,
        zone: cell ? zones.get(cell.cellId)! : null,
        warnings: now ? [...now.hard, ...now.soft] : [],
      };
    }),
    baselineTravelM: round(baseline),
    proposedTravelM: round(proposed),
    savedTravelM: round(baseline - proposed),
    reductionPct: baseline > 0 ? round(((baseline - proposed) / baseline) * 100) : 0,
    moves,
    blocked,
    skippedSkus: skipped,
  };
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}
