import { cleanDemand, decodeCsv, DemandPoint, parseDemandCsv } from '../demand-history';

const TODAY = '2026-12-24';
const day = (i: number) =>
  new Date(Date.UTC(2026, 8, 7) + i * 86_400_000).toISOString().slice(0, 10); // Monday
const series = (n: number, qty: (i: number) => number | null, productId = 'p'): DemandPoint[] =>
  Array.from({ length: n }, (_, i) => ({ productId, day: day(i), qty: qty(i) })).filter(
    (p): p is DemandPoint => p.qty !== null,
  );

describe('parseDemandCsv', () => {
  it('reads Russian Excel files: semicolons, local dates, decimal comma, quotes, any column order', () => {
    const { rows, errors } = parseDemandCsv(
      '\uFEFFДата;Количество;Артикул;Склад\r\n01.12.2026;"1 234,5";"A;""1""";x\r\n\r\n2026-12-02;0;B;x\r\n',
      TODAY,
    );
    expect(errors).toEqual([]);
    expect(rows).toEqual([
      { line: 2, sku: 'A;"1"', day: '2026-12-01', qty: 1234.5 },
      { line: 4, sku: 'B', day: '2026-12-02', qty: 0 },
    ]);
  });

  it('names the line of every bad value and keeps the good ones', () => {
    const { rows, errors } = parseDemandCsv(
      [
        'sku,date,quantity',
        ',2026-12-01,1',
        'A,31.02.2026,1',
        'A,2027-01-01,1',
        'A,2025-01-01,1',
        'A,2026-12-01,-3',
        'A,2026-12-01',
        'A,2026-12-01,2',
      ].join('\n'),
      TODAY,
    );
    expect(errors.map((e) => e.line)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(rows).toHaveLength(1);
  });

  it('refuses a file without the needed columns', () => {
    expect(() => parseDemandCsv('a,b\n1,2', TODAY)).toThrow('Нужны столбцы');
    expect(() => parseDemandCsv('', TODAY)).toThrow('Нужны столбцы');
  });

  it('decodes windows-1251 as well as UTF-8', () => {
    expect(decodeCsv(Uint8Array.from([0xc4, 0xe0, 0xf2, 0xe0]))).toBe('Дата');
    expect(decodeCsv(new TextEncoder().encode('Дата'))).toBe('Дата');
  });
});

describe('cleanDemand', () => {
  it('lowers a one-off spike but keeps a regular weekly peak', () => {
    const peaks = series(70, (i) => (i % 7 === 4 ? 100 : 10));
    expect(cleanDemand(peaks).outliers).toEqual([]);
    const spike = series(70, (i) => (i === 30 ? 500 : 10));
    const cleaned = cleanDemand(spike);
    expect(cleaned.outliers).toEqual([{ productId: 'p', day: day(30), qty: 500, replacedBy: 30 }]);
    expect(cleaned.points.find((p) => p.day === day(30))?.qty).toBe(30);
  });

  it('does not judge a short history', () => {
    expect(cleanDemand(series(7, (i) => (i === 3 ? 500 : 1))).outliers).toEqual([]);
  });

  it('fills a lost day, but not days off, not a slow product, not a day the system itself recorded', () => {
    const lost = [15, 16];
    const points = [
      ...series(70, (i) => (i % 7 >= 5 || lost.includes(i) ? null : 10)),
      ...series(70, (i) => (i % 14 === 0 ? 4 : null), 'slow'),
    ];
    const cleaned = cleanDemand(points, [day(16)]);
    expect(cleaned.gapDays).toEqual([day(15)]);
    expect(cleaned.points.filter((p) => p.day === day(15))).toEqual([
      { productId: 'p', day: day(15), qty: 10 },
    ]);
    expect(cleaned.points).toHaveLength(points.length + 1);
  });

  it('accepts no data', () => {
    expect(cleanDemand([])).toEqual({ points: [], outliers: [], gapDays: [] });
  });
});
