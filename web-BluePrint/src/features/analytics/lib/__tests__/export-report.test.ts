import { strFromU8, unzipSync } from 'fflate'
import { filterRows, toCsv, toXlsx } from '../export-report'

const report = {
  title: 'Остатки',
  header: ['Товар', 'Количество'],
  rows: [['=HYPERLINK("x")', 5], ['Кофе; "молотый" <b>\u000b', -3], [null, null]],
}

it('writes CSV that Excel opens as a table and never runs as a formula', () => {
  expect(toCsv(report)).toBe('\ufeffТовар;Количество\r\n"\'=HYPERLINK(""x"")";5\r\n"Кофе; ""молотый"" <b>";-3\r\n;')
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
