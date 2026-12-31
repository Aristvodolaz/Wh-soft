import { AbcXyzThresholds } from '../../domain/slotting/abc-xyz';
import { ErgonomicRules } from '../../domain/slotting/slotting-engine';

/** Saved per warehouse. Shares and variation in whole percent, as the manager sees them. */
export interface SlottingSettings {
  /** Class A covers this share of picks, A and B together the second one. */
  abcAPct: number;
  abcBPct: number;
  /** Weekly demand varies up to this: X, then Y. More is Z. */
  xyzXPct: number;
  xyzYPct: number;
  /** A unit heavier than this must not lie above `maxHeavyLevel`. */
  heavyKg: number;
  maxHeavyLevel: number;
  goldenFrom: number;
  goldenTo: number;
}

export const DEFAULT_SLOTTING: SlottingSettings = {
  abcAPct: 80,
  abcBPct: 95,
  xyzXPct: 50,
  xyzYPct: 100,
  heavyKg: 15,
  maxHeavyLevel: 2,
  goldenFrom: 2,
  goldenTo: 3,
};

export const thresholdsOf = (s: SlottingSettings): AbcXyzThresholds => ({
  a: s.abcAPct / 100,
  b: s.abcBPct / 100,
  x: s.xyzXPct / 100,
  y: s.xyzYPct / 100,
});

export const rulesOf = ({
  heavyKg,
  maxHeavyLevel,
  goldenFrom,
  goldenTo,
}: SlottingSettings): ErgonomicRules => ({ heavyKg, maxHeavyLevel, goldenFrom, goldenTo });
