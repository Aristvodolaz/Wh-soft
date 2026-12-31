import { buildXls, excelDate, XlsLimitError } from '../export-xls'

/** Reads the file back by the format: container → stream → records. Excel and xlrd were checked by hand. */
function read(file: Uint8Array) {
  const v = new DataView(file.buffer, file.byteOffset, file.byteLength)
  expect(file.length % 512).toBe(0)
  const at = (sector: number) => (sector + 1) * 512
  const u32s = (from: number, n: number) => Array.from({ length: n }, (_, i) => v.getUint32(from + i * 4, true))
  const fatSectors = u32s(76, 109).filter((s) => s < 0xfffffff0)
  for (let s = v.getUint32(68, true); s < 0xfffffff0; s = v.getUint32(at(s) + 508, true)) {
    fatSectors.push(...u32s(at(s), 127).filter((x) => x < 0xfffffff0))
  }
  expect(fatSectors).toHaveLength(v.getUint32(44, true))
  const fat = fatSectors.flatMap((s) => u32s(at(s), 128))
  const entry = at(v.getUint32(48, true)) + 128
  const stream: number[] = []
  for (let s = v.getUint32(entry + 116, true); s < 0xfffffff0; s = fat[s]) for (const b of file.subarray(at(s), at(s) + 512)) stream.push(b)
  const book = new DataView(Uint8Array.from(stream).buffer)
  expect(stream).toHaveLength(Math.ceil(v.getUint32(entry + 120, true) / 512) * 512)

  const records: Array<{ id: number; from: number; to: number }> = []
  for (let p = 0; p + 4 <= book.byteLength && book.getUint16(p, true); ) {
    const to = p + 4 + book.getUint16(p + 2, true)
    expect(to - p - 4).toBeLessThanOrEqual(8224)
    records.push({ id: book.getUint16(p, true), from: p + 4, to })
    p = to
  }
  const strings: string[] = []
  let r = records.findIndex((x) => x.id === 0xfc)
  let p = records[r].from + 8
  for (let left = book.getUint32(records[r].from + 4, true); left > 0; left--) {
    if (p === records[r].to) p = records[++r].from
    let n = book.getUint16(p, true)
    p += 3
    let text = ''
    for (; n > 0; n--, p += 2) {
      if (p === records[r].to) p = records[++r].from + 1
      text += String.fromCharCode(book.getUint16(p, true))
    }
    strings.push(text)
  }
  const cells: Record<string, string | number> = {}
  const formats: Record<string, number> = {}
  for (const { id, from } of records) {
    const key = `${book.getUint16(from, true)}:${book.getUint16(from + 2, true)}`
    if (id === 0x0203) cells[key] = book.getFloat64(from + 6, true)
    else if (id === 0x00fd) cells[key] = strings[book.getUint32(from + 6, true)]
    else continue
    formats[key] = book.getUint16(from + 4, true)
  }
  return { cells, formats, ids: records.map((x) => x.id) }
}

it('is a compound file with texts, numbers and dates; a formula stays a text', () => {
  const file = buildXls({
    title: 'Остатки [1]/2',
    header: ['Товар', 'Количество', 'Годен до', 'Дата'],
    rows: [
      ['=HYPERLINK("x")', -3.5, '31.12.2026', '31.12.2026 18:00'],
      ['31.12.2026', 0, null, ''],
    ],
    dates: [2, 3],
  })
  expect([...file.subarray(0, 8)]).toEqual([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
  const { cells, formats, ids } = read(file)
  expect(cells).toEqual({
    '0:0': 'Товар', '0:1': 'Количество', '0:2': 'Годен до', '0:3': 'Дата',
    '1:0': '=HYPERLINK("x")', '1:1': -3.5, '1:2': 46387, '1:3': 46387.75,
    '2:0': '31.12.2026', '2:1': 0, // a lot number that looks like a date is still a text
  })
  expect([formats['0:0'], formats['1:0'], formats['1:2'], formats['1:3']]).toEqual([16, 15, 17, 18])
  expect(ids).not.toContain(0x0006) // no formula records at all
})

it('keeps texts that cross the record limit, up to the longest one', () => {
  const rows = Array.from({ length: 3000 }, (_, i) => [`Строка ${i} ${'ж'.repeat(i % 97)}`, i])
  rows.push(['Ё'.repeat(32_767), 1])
  const { cells } = read(buildXls({ title: 'x', header: ['a', 'b'], rows }))
  rows.forEach(([text, n], i) => expect([cells[`${i + 1}:0`], cells[`${i + 1}:1`]]).toEqual([text, n]))
})

it('writes a file so large that the sector table needs its own index', () => {
  const rows = Array.from({ length: 65_535 }, (_, i) => Array.from({ length: 8 }, (_, c) => i + c))
  const file = buildXls({ title: 'x', header: Array(8).fill('h'), rows })
  expect(file.length).toBeGreaterThan(109 * 128 * 512)
  expect(read(file).cells['65535:7']).toBe(65_541)
}, 30_000)

it('refuses what does not fit instead of cutting it', () => {
  const build = (rows: number, columns: number, text = '') => () =>
    buildXls({ title: 'x', header: Array(columns).fill('h'), rows: Array(rows).fill([text]) })
  expect(build(65_535, 1)).not.toThrow()
  expect(build(65_536, 1)).toThrow(XlsLimitError)
  expect(build(65_536, 1)).toThrow(/65.536 строк.*Скачайте XLSX/)
  expect(build(1, 257)).toThrow(/256 столбцов.*Скачайте XLSX/)
  expect(build(1, 1, 'x'.repeat(32_768))).toThrow(/32.767 знаков/)
})

it('reads only real dates', () => {
  expect(excelDate('01.03.1900')).toBe(61)
  expect(['31.02.2026', '01.01.1900', '1.1.2026', 'L-31.12.2026'].map(excelDate)).toEqual([null, null, null, null])
})
