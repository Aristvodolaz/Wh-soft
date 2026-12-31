import Papa from 'papaparse'
import { strFromU8, unzipSync } from 'fflate'
import { filterRows, toCsv, toXlsx } from '../export-report'

const report = {
  title: 'Остатки',
  header: ['Товар', 'Количество'],
  rows: [['=HYPERLINK("x")', 5], ['Кофе; "молотый" <b>\u000b', -3], [null, null]],
  dates: [],
  timeZone: 'Europe/Moscow',
  generatedAt: '31.12.2026 12:00',
}

it('writes CSV that Excel opens as a table and never runs as a formula', () => {
  expect(toCsv(report)).toBe('\ufeffТовар;Количество\r\n"\'=HYPERLINK(""x"")";5\r\n"Кофе; ""молотый"" <b>";-3\r\n;')
})

it('writes fractions with a comma, or Russian Excel turns them into dates', () => {
  const rows = [[1.12, '1.12'], [-1.5, 3]]
  expect(toCsv({ ...report, rows })).toContain('\r\n1,12;1.12\r\n')
  // a negative number must not be taken for a formula
  expect(toCsv({ ...report, rows })).toMatch(/\r\n-1,5;3$/)
})

it('never writes user text as a formula, whatever it begins with', () => {
  const texts = ['=1+1', '+7 900', '-1+2', '@SUM(1)', '\t=1', '\r=1', '=1+1\nвторая строка', '\u0000=1']
  const risky = { ...report, header: ['Товар'], rows: texts.map((t) => [t]) }
  const lines = Papa.parse<string[]>(toCsv(risky).slice(1), { delimiter: ';' }).data.slice(1)
  expect(lines.map((l) => l[0][0])).toEqual(texts.map(() => "'"))
  const sheet = strFromU8(unzipSync(toXlsx(risky))['xl/worksheets/sheet1.xml'])
  expect(sheet).not.toContain('<f')
  expect(sheet.match(/t="inlineStr"/g)).toHaveLength(texts.length + 1)
})

it('writes numbers as numbers and drops characters Excel refuses', () => {
  const sheet = strFromU8(unzipSync(toXlsx(report))['xl/worksheets/sheet1.xml'])
  expect(sheet).toContain('<v>-3</v>')
  expect(sheet).toContain('&lt;b&gt;</t>')
})

it('keeps the rows that hold every word of the filter', () => {
  const rows = [['Кофе', 'Анна', 5], ['Кофе', 'Борис', 7], ['Чай', null, 5]]
  expect(filterRows(rows, ' кофе  АННА')).toEqual([rows[0]])
  expect(filterRows(rows, '5')).toEqual([rows[0], rows[2]])
  expect(filterRows(rows, ' ')).toBe(rows)
})
