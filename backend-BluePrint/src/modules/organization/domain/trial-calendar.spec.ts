import {
  addCalendarMonths,
  CivilDateTime,
  civilInZone,
  daysInMonth,
  extendedTrialEnd,
  isValidTimeZone,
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
    expect(addCalendarMonths(civil(2027, 1, 31), 3)).toMatchObject({
      year: 2027,
      month: 4,
      day: 30,
    });
  });

  it('clamps Nov 30 to Feb 28 in a common year', () => {
    expect(addCalendarMonths(civil(2026, 11, 30), 3)).toMatchObject({
      year: 2027,
      month: 2,
      day: 28,
    });
  });

  it('clamps Nov 30 to Feb 29 when the target year is a leap year', () => {
    expect(addCalendarMonths(civil(2027, 11, 30), 3)).toMatchObject({
      year: 2028,
      month: 2,
      day: 29,
    });
  });

  it('May 31 + 3 months is Aug 31 (no clamp: August has 31 days)', () => {
    expect(addCalendarMonths(civil(2027, 5, 31), 3)).toMatchObject({ month: 8, day: 31 });
  });

  it('crosses the year boundary in December', () => {
    expect(addCalendarMonths(civil(2026, 12, 16), 3)).toMatchObject({
      year: 2027,
      month: 3,
      day: 16,
    });
    expect(addCalendarMonths(civil(2026, 12, 31), 3)).toMatchObject({
      year: 2027,
      month: 3,
      day: 31,
    });
  });

  it('keeps the time of day', () => {
    expect(addCalendarMonths(civil(2027, 1, 15, 13, 45), 3)).toMatchObject({
      hour: 13,
      minute: 45,
    });
  });
});

describe('trialWindow and time zones', () => {
  const end = (iso: string, zone?: string) =>
    trialWindow(new Date(iso), zone).trialEndsAt.toISOString();

  it('lasts three calendar months, across a short month, a year boundary and a leap day', () => {
    expect(end('2027-01-31T10:00:00Z')).toBe('2027-04-30T10:00:00.000Z');
    expect(end('2026-12-16T08:00:00Z')).toBe('2027-03-16T08:00:00.000Z');
    expect(end('2027-11-30T00:00:00Z')).toBe('2028-02-29T00:00:00.000Z');
  });

  it('counts the months in the organisation zone, DST included', () => {
    // 2027-01-31 23:30 in New York (EST) ends 2027-04-30 23:30 EDT.
    expect(end('2027-02-01T04:30:00Z', 'America/New_York')).toBe('2027-05-01T03:30:00.000Z');
    expect(end('2027-02-01T04:30:00Z')).toBe('2027-05-01T04:30:00.000Z');
    // 2027-01-01 01:30 in Kolkata ends 2027-04-01 01:30.
    expect(end('2026-12-31T20:00:00Z', 'Asia/Kolkata')).toBe('2027-03-31T20:00:00.000Z');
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

  it('a local time skipped by DST moves forward east and west of Greenwich', () => {
    // 02:30 does not exist on these days: it becomes 03:30, never 01:30.
    expect(end('2026-12-28T01:30:00Z', 'Europe/Berlin')).toBe('2027-03-28T01:30:00.000Z');
    expect(end('2026-12-14T07:30:00Z', 'America/New_York')).toBe('2027-03-14T07:30:00.000Z');
  });
});

describe('isValidTimeZone', () => {
  it('accepts IANA names and rejects junk', () => {
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Europe/Moscow')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
    expect(isValidTimeZone('+03:00')).toBe(false); // PostgreSQL would read it as UTC-3
    expect(isValidTimeZone('x'.repeat(65))).toBe(false);
  });
});

describe('extendedTrialEnd', () => {
  const now = new Date('2027-01-31T12:00:00Z');
  it('adds days to the current end when it is in the future', () => {
    const end = new Date('2027-03-01T00:00:00Z');
    expect(extendedTrialEnd(now, end, 'DAYS_7').toISOString()).toBe('2027-03-08T00:00:00.000Z');
    expect(extendedTrialEnd(now, end, 'DAYS_30').toISOString()).toBe('2027-03-31T00:00:00.000Z');
  });
  it('restarts from now when the trial already lapsed or has no end', () => {
    expect(extendedTrialEnd(now, new Date('2026-12-01T00:00:00Z'), 'DAYS_14').toISOString()).toBe(
      '2027-02-14T12:00:00.000Z',
    );
    expect(extendedTrialEnd(now, null, 'DAYS_7').toISOString()).toBe('2027-02-07T12:00:00.000Z');
  });
  it('clamps one month from 31 January to 28 February, and to 29 in a leap year', () => {
    expect(extendedTrialEnd(now, null, 'MONTH_1').toISOString()).toBe('2027-02-28T12:00:00.000Z');
    expect(extendedTrialEnd(new Date('2028-01-31T12:00:00Z'), null, 'MONTH_1').toISOString()).toBe(
      '2028-02-29T12:00:00.000Z',
    );
  });
  it('adds three calendar months across the year boundary', () => {
    expect(extendedTrialEnd(new Date('2026-11-30T12:00:00Z'), null, 'MONTH_3').toISOString()).toBe(
      '2027-02-28T12:00:00.000Z',
    );
  });
  it('uses the organisation zone for month arithmetic', () => {
    // 31 Jan 23:00Z is 1 Feb 08:00 in Tokyo; +1 month is 1 Mar 08:00 JST = 28 Feb 23:00Z.
    expect(
      extendedTrialEnd(
        new Date('2027-01-31T23:00:00Z'),
        null,
        'MONTH_1',
        'Asia/Tokyo',
      ).toISOString(),
    ).toBe('2027-02-28T23:00:00.000Z');
  });
});
