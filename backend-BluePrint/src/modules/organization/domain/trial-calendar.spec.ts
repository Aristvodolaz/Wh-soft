import {
  addCalendarMonths,
  CivilDateTime,
  civilInZone,
  daysInMonth,
  trialWindow,
  zonedCivilToInstant,
} from './trial-calendar';

const civil = (year: number, month: number, day: number, hour = 0, minute = 0): CivilDateTime => ({
  year,
  month,
  day,
  hour,
  minute,
  second: 0,
  millisecond: 0,
});

describe('daysInMonth', () => {
  it('handles leap and common years', () => {
    expect(daysInMonth(2028, 2)).toBe(29);
    expect(daysInMonth(2027, 2)).toBe(28);
    expect(daysInMonth(2000, 2)).toBe(29);
    expect(daysInMonth(1900, 2)).toBe(28);
    expect(daysInMonth(2027, 4)).toBe(30);
    expect(daysInMonth(2027, 12)).toBe(31);
  });
});

describe('addCalendarMonths (three months)', () => {
  it('clamps Jan 31 to Apr 30', () => {
    expect(addCalendarMonths(civil(2027, 1, 31), 3)).toMatchObject({ year: 2027, month: 4, day: 30 });
  });

  it('clamps Nov 30 to Feb 28 in a common year', () => {
    expect(addCalendarMonths(civil(2026, 11, 30), 3)).toMatchObject({ year: 2027, month: 2, day: 28 });
  });

  it('clamps Nov 30 to Feb 29 when the target year is a leap year', () => {
    expect(addCalendarMonths(civil(2027, 11, 30), 3)).toMatchObject({ year: 2028, month: 2, day: 29 });
  });

  it('May 31 + 3 months is Aug 31 (no clamp: August has 31 days)', () => {
    expect(addCalendarMonths(civil(2027, 5, 31), 3)).toMatchObject({ month: 8, day: 31 });
  });

  it('crosses the year boundary in December', () => {
    expect(addCalendarMonths(civil(2026, 12, 16), 3)).toMatchObject({ year: 2027, month: 3, day: 16 });
    expect(addCalendarMonths(civil(2026, 12, 31), 3)).toMatchObject({ year: 2027, month: 3, day: 31 });
  });

  it('keeps the time of day', () => {
    expect(addCalendarMonths(civil(2027, 1, 15, 13, 45), 3)).toMatchObject({ hour: 13, minute: 45 });
  });
});

describe('trialWindow with time zones', () => {
  it('UTC default: 2027-01-31T10:00Z ends 2027-04-30T10:00Z', () => {
    const w = trialWindow(new Date('2027-01-31T10:00:00Z'));
    expect(w.trialEndsAt.toISOString()).toBe('2027-04-30T10:00:00.000Z');
  });

  it('America/New_York: local 2027-01-31 23:30 (EST, UTC-5) ends 2027-04-30 23:30 EDT = 2027-05-01T03:30Z', () => {
    const activated = new Date('2027-02-01T04:30:00Z'); // 2027-01-31 23:30 in New York
    const w = trialWindow(activated, 'America/New_York');
    expect(w.trialEndsAt.toISOString()).toBe('2027-05-01T03:30:00.000Z');
  });

  it('same instant gives a different end in UTC than in a zone where the local date differs', () => {
    const activated = new Date('2027-02-01T04:30:00Z');
    const utc = trialWindow(activated, 'UTC').trialEndsAt.toISOString();
    const ny = trialWindow(activated, 'America/New_York').trialEndsAt.toISOString();
    expect(utc).toBe('2027-05-01T04:30:00.000Z');
    expect(ny).not.toBe(utc);
  });

  it('Asia/Kolkata (UTC+5:30, no DST) keeps a fixed offset', () => {
    const activated = new Date('2026-12-31T20:00:00Z'); // 2027-01-01 01:30 IST
    const w = trialWindow(activated, 'Asia/Kolkata');
    // 2027-01-01 01:30 IST + 3 months = 2027-04-01 01:30 IST = 2027-03-31T20:00Z
    expect(w.trialEndsAt.toISOString()).toBe('2027-03-31T20:00:00.000Z');
  });

  it('crosses a year boundary in a zone: 2026-12-16 local 09:00 Europe/Berlin ends 2027-03-16 09:00 CET', () => {
    const activated = new Date('2026-12-16T08:00:00Z'); // 09:00 CET
    const w = trialWindow(activated, 'Europe/Berlin');
    expect(w.trialEndsAt.toISOString()).toBe('2027-03-16T08:00:00.000Z');
  });

  it('civilInZone reads the local calendar date', () => {
    expect(civilInZone(new Date('2027-02-01T04:30:00Z'), 'America/New_York')).toMatchObject({
      year: 2027,
      month: 1,
      day: 31,
      hour: 23,
      minute: 30,
    });
  });

  it('zonedCivilToInstant inverts civilInZone across a DST change (Europe/Berlin, 2027-03-28)', () => {
    const instant = zonedCivilToInstant(civil(2027, 3, 28, 12, 0), 'Europe/Berlin');
    expect(instant.toISOString()).toBe('2027-03-28T10:00:00.000Z');
  });
});
