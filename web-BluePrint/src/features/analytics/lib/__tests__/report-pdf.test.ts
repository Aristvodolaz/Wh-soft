import { readFileSync } from 'fs'
import { join } from 'path'
import { strFromU8, unzlibSync } from 'fflate'
import { buildReportPdf, parseFont } from '../report-pdf'

const fontFile = new Uint8Array(readFileSync(join(process.cwd(), 'public/fonts/dejavu-sans-report.ttf')))
const report = (rows: Array<Array<string | number | null>>) => ({ title: 'Остатки', header: ['Товар', 'Количество'], rows })

/** Reads the file back the way a viewer does: by the offset table, streams and the glyph map. */
function read(pdf: Uint8Array) {
  const raw = Buffer.from(pdf).toString('latin1')
  const xref = Number(/startxref\n(\d+)/.exec(raw)?.[1])
  const offsets = raw.slice(xref).split('\n').filter((l) => l.endsWith(' n ')).map((l) => Number(l.slice(0, 10)))
  offsets.forEach((o, i) => expect(raw.startsWith(`${i + 1} 0 obj`, o)).toBe(true))
  const stream = (id: number) => {
    const at = raw.indexOf('stream\n', offsets[id - 1]) + 7
    const length = Number(/\/Length (\d+)>>/.exec(raw.slice(offsets[id - 1], at))?.[1])
    const bytes = pdf.subarray(at, at + length)
    return strFromU8(raw.slice(offsets[id - 1], at).includes('FlateDecode') ? unzlibSync(bytes) : bytes)
  }
  const letters = new Map([...stream(7).matchAll(/<([0-9a-f]{4})> <([0-9a-f]{4})>/g)].map((m) => [m[1], String.fromCharCode(parseInt(m[2], 16))]))
  const count = Number(/\/Count (\d+)/.exec(raw)?.[1])
  return Array.from({ length: count }, (_, i) =>
    [...(stream(9 + i * 3) + stream(10 + i * 3)).matchAll(/<([0-9a-f]+)> Tj/g)].map((m) => (m[1].match(/.{4}/g) ?? []).map((g) => letters.get(g)).join('')),
  )
}

it('knows Russian letters, the rouble sign and the number sign', () => {
  const font = parseFont(fontFile)
  for (const ch of 'Ёё«»№₽—') expect(font.glyph(ch.codePointAt(0) as number)).not.toBe(font.glyph(0x3f))
})

it('keeps every value readable, also a word wider than its column', async () => {
  const long = 'Х'.repeat(300)
  const [page] = read(await buildReportPdf(report([['Ёлка «Ель» № 5\n(a) \\', -3.5], [long, null]]), 'Склад: Основной', fontFile))
  expect(page).toEqual(expect.arrayContaining(['Остатки', 'Склад: Основной', 'Товар', 'Ёлка «Ель» № 5 (a) \\', '-3.5', 'Страница 1 из 1']))
  expect(page.filter((t) => /^Х+$/.test(t)).join('')).toBe(long)
})

it('puts all rows of a long report on pages with a header and a number', async () => {
  const rows = Array.from({ length: 12_000 }, (_, i) => [`Товар-${i}`, i])
  const pages = read(await buildReportPdf(report(rows), 'x', fontFile))
  expect(pages.length).toBeGreaterThan(30)
  pages.forEach((p, i) => {
    expect(p).toContain('Количество')
    expect(p).toContain(`Страница ${i + 1} из ${pages.length}`)
  })
  expect(pages.flat().filter((t) => /^Товар-\d+$/.test(t))).toEqual(rows.map((r) => r[0]))
})
