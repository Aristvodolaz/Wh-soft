/**
 * Trial length and calendar arithmetic for its extensions.
 *
 * Rule: the trial ends three calendar months after activation (owner's decision of 2027-01-01; the business plan says 30 days).
 * Months use the civil wall-clock time in the organisation's IANA time zone, for the trial and for its extensions.
 * If the target month is shorter, the day clamps to its last day (Jan 31 -> Apr 30).
 * A wall-clock time that does not exist (the clock jumps forward) moves forward by the jump, in every zone.
 */

export interface CivilDateTime {
  year: number;
  /** 1-12 */
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
}

export const TRIAL_MONTHS = 3;

/** month is 1-12. Date.UTC(y, m, 0) is the last day of 1-based month m, leap years included. */
export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addCalendarMonths(start: CivilDateTime, months: number): CivilDateTime {
  const total = start.year * 12 + (start.month - 1) + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12 + 1;
  const day = Math.min(start.day, daysInMonth(year, month));
  return { ...start, year, month, day };
}

/** Civil date and time of an instant as seen in the given IANA time zone. */
export function civilInZone(instant: Date, timeZone: string): CivilDateTime {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const parts = Object.fromEntries(fmt.formatToParts(instant).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    millisecond: instant.getUTCMilliseconds(),
  };
}

/** Offset of the zone from UTC at this instant, in milliseconds (second resolution). */
function offsetMs(instantMs: number, timeZone: string): number {
  const c = civilInZone(new Date(instantMs), timeZone);
  const wall = Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute, c.second);
  return wall - Math.floor(instantMs / 1000) * 1000;
}

/** Converts a civil wall-clock time in a zone to an instant. A time skipped by DST moves forward by the jump. */
export function zonedCivilToInstant(c: CivilDateTime, timeZone: string): Date {
  const wall = Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute, c.second, c.millisecond);
  const first = wall - offsetMs(wall, timeZone);
  const second = wall - offsetMs(first, timeZone);
  const exists = offsetMs(second, timeZone) === offsetMs(first, timeZone);
  return new Date(exists ? second : Math.max(first, second));
}

export interface TrialWindow {
  trialStartedAt: Date;
  /** Exclusive: the trial is over at this instant. */
  trialEndsAt: Date;
}

export function trialWindow(activatedAt: Date, timeZone = 'UTC'): TrialWindow {
  const end = addCalendarMonths(civilInZone(activatedAt, timeZone), TRIAL_MONTHS);
  return {
    trialStartedAt: activatedAt,
    trialEndsAt: zonedCivilToInstant(end, timeZone),
  };
}

/**
 * True when the runtime knows the IANA zone. Intl throws RangeError for unknown names. Offsets such as "+03:00"
 * are refused: Intl accepts them, but PostgreSQL reads them with the opposite sign.
 */
export function isValidTimeZone(timeZone: string): boolean {
  if (typeof timeZone !== 'string' || timeZone.length === 0 || timeZone.length > 64) return false;
  if (/^[+-]/.test(timeZone)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export const TRIAL_EXTENSION_PRESETS = [
  'DAYS_7',
  'DAYS_14',
  'DAYS_30',
  'MONTH_1',
  'MONTH_3',
] as const;
export type TrialExtensionPreset = (typeof TRIAL_EXTENSION_PRESETS)[number];

/**
 * New trial end for a preset extension. The base is the later of "now" and the current end, so an
 * extension never shortens the trial and an already lapsed trial restarts from now. Month presets use
 * calendar arithmetic in the organisation zone; day presets add whole 24h periods.
 */
export function extendedTrialEnd(
  now: Date,
  currentEnd: Date | null,
  preset: TrialExtensionPreset,
  timeZone = 'UTC',
): Date {
  const base = currentEnd && currentEnd.getTime() > now.getTime() ? currentEnd : now;
  const days = { DAYS_7: 7, DAYS_14: 14, DAYS_30: 30 } as const;
  if (preset in days)
    return new Date(base.getTime() + days[preset as keyof typeof days] * 86_400_000);
  const months = preset === 'MONTH_1' ? 1 : 3;
  return zonedCivilToInstant(addCalendarMonths(civilInZone(base, timeZone), months), timeZone);
}
