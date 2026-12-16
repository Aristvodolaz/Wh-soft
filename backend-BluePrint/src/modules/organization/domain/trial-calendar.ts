/**
 * Calendar arithmetic for the three-month trial.
 *
 * Rule: the trial ends at the same civil wall-clock time three calendar months after activation,
 * in the organisation's IANA time zone (UTC when none is given). If the target month is shorter,
 * the day clamps to the last day of that month (Jan 31 -> Apr 30; Nov 30 -> Feb 28/29).
 * Known limit: a wall-clock time that falls in a DST gap resolves to the shifted instant.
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

/** Converts a civil wall-clock time in a zone to an instant, correcting once for DST. */
export function zonedCivilToInstant(c: CivilDateTime, timeZone: string): Date {
  const wall = Date.UTC(c.year, c.month - 1, c.day, c.hour, c.minute, c.second, c.millisecond);
  let ms = wall - offsetMs(wall, timeZone);
  const corrected = wall - offsetMs(ms, timeZone);
  if (corrected !== ms) ms = corrected;
  return new Date(ms);
}

export interface TrialWindow {
  trialStartedAt: Date;
  /** Exclusive: the trial is over at this instant. */
  trialEndsAt: Date;
}

export function trialWindow(activatedAt: Date, timeZone = 'UTC'): TrialWindow {
  const start = civilInZone(activatedAt, timeZone);
  const end = addCalendarMonths(start, TRIAL_MONTHS);
  return {
    trialStartedAt: activatedAt,
    trialEndsAt: zonedCivilToInstant(end, timeZone),
  };
}
