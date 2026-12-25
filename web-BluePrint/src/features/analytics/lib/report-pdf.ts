import { strToU8, zlibSync } from 'fflate'

/**
 * Table report as a PDF file: A4 landscape, a header on every page, page numbers, selectable text.
 * The font is embedded (public/fonts/dejavu-sans-report.ttf: Latin and Cyrillic of DejaVu Sans), so the
 * file looks the same everywhere and does not depend on a print dialog.
 */
interface Font {
  data: Uint8Array
  unitsPerEm: number
  ascent: number
  descent: number
  bbox: number[]
  glyph: (codePoint: number) => number
  width: (glyph: number) => number
}

const PAGE = { w: 842, h: 595, margin: 28 }
const SIZE = 7.5
const LINE = 9.5
const PAD = 3
const MAX_COLUMN = 190

/** Reads the four tables of a TrueType file that a PDF needs. */
export function parseFont(data: Uint8Array): Font {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const tables: Record<string, number> = {}
  for (let i = 0; i < v.getUint16(4); i++) {
    const at = 12 + i * 16
    tables[String.fromCharCode(...data.subarray(at, at + 4))] = v.getUint32(at + 8)
  }
  const { head, hhea, hmtx, cmap } = tables
  if (![head, hhea, hmtx, cmap].every(Boolean)) throw new Error('Unsupported font file')
  const metrics = v.getUint16(hhea + 34)

  const glyphs = new Map<number, number>()
  for (let i = 0; i < v.getUint16(cmap + 2); i++) {
    const t = cmap + v.getUint32(cmap + 4 + i * 8 + 4)
    if (v.getUint16(t) !== 4) continue
    const seg = v.getUint16(t + 6)
    for (let s = 0; s < seg; s += 2) {
      const end = v.getUint16(t + 14 + s)
      const start = v.getUint16(t + 16 + seg + s)
      const delta = v.getUint16(t + 16 + seg * 2 + s)
      const rangeAt = t + 16 + seg * 3 + s
      const range = v.getUint16(rangeAt)
      for (let c = start; c <= end && c < 0xffff; c++) {
        const raw = range ? v.getUint16(rangeAt + range + (c - start) * 2) : c
        const g = range && !raw ? 0 : (raw + delta) & 0xffff
        if (g) glyphs.set(c, g)
      }
    }
  }
  const unknown = glyphs.get(0x3f) ?? 0
  return {
    data,
    unitsPerEm: v.getUint16(head + 18),
    bbox: [0, 2, 4, 6].map((o) => v.getInt16(head + 36 + o)),
    ascent: v.getInt16(hhea + 4),
    descent: v.getInt16(hhea + 6),
    glyph: (c) => glyphs.get(c) ?? unknown,
    width: (g) => v.getUint16(hmtx + Math.min(g, metrics - 1) * 4),
  }
}

type Cell = string | number | null

export async function buildReportPdf(
  report: { title: string; header: string[]; rows: Cell[][] },
  subtitle: string,
  fontFile: Uint8Array,
): Promise<Uint8Array> {
  const font = parseFont(fontFile)
  const used = new Map<number, number>()
  const em = font.unitsPerEm
  // One entry per UTF-16 unit: a 50 000-row report asks for millions of letters.
  const glyphOf = new Int32Array(0x10000).fill(-1)
  const widthOf = new Float32Array(0x10000)
  const hexOf: string[] = []
  const load = (c: number) => {
    const g = font.glyph(c)
    glyphOf[c] = g
    widthOf[c] = font.width(g) / em
    hexOf[c] = g.toString(16).padStart(4, '0')
    if (!used.has(g)) used.set(g, c)
  }
  const measure = (text: string, size = SIZE) => {
    let w = 0
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i)
      if (glyphOf[c] < 0) load(c)
      w += widthOf[c]
    }
    return w * size
  }
  const hex = (text: string) => {
    let out = ''
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i)
      if (glyphOf[c] < 0) load(c)
      out += hexOf[c]
    }
    return out
  }
  // eslint-disable-next-line no-control-regex
  const show = (v: Cell) => (v === null ? '' : String(v).replace(/[\u0000-\u001f]+/g, ' ').trim())

  /** Lines of a cell. A word longer than the column is broken, nothing is cut off. */
  const wrap = (text: string, width: number): string[] => {
    if (measure(text) <= width) return [text]
    const lines: string[] = []
    let line = ''
    for (let word of text.split(/\s+/)) {
      if (line && measure(`${line} ${word}`) <= width) {
        line += ` ${word}`
        continue
      }
      if (line) lines.push(line)
      while (measure(word) > width) {
        let n = 1
        while (n < word.length && measure(word.slice(0, n + 1)) <= width) n++
        lines.push(word.slice(0, n))
        word = word.slice(n)
      }
      line = word
    }
    if (line) lines.push(line)
    return lines
  }

  // Column widths: as wide as the content asks, shrunk in proportion but never below the longest header word.
  const space = PAGE.w - PAGE.margin * 2
  // Evenly from the whole report: numbers and codes grow longer towards its end.
  const step = Math.ceil(report.rows.length / 4000)
  const sample = report.rows.filter((_, i) => i % step === 0 || i >= report.rows.length - 50)
  const floor = report.header.map((h) => Math.max(...h.split(' ').map((w) => measure(w))) + PAD * 2 + 1)
  const wish = report.header.map((h, i) => {
    let w = Math.max(floor[i], Math.min(measure(h) + PAD * 2, 90))
    for (const row of sample) w = Math.max(w, measure(show(row[i])) + PAD * 2 + 1)
    return Math.min(w, MAX_COLUMN)
  })
  const total = (a: number[]) => a.reduce((x, y) => x + y, 0)
  const over = Math.max(0, total(wish) - space)
  const slack = total(wish) - total(floor)
  const cols = wish.map((w, i) => (over && slack > 0 ? w - ((w - floor[i]) * Math.min(over, slack)) / slack : w))
  const fit = Math.min(1, space / total(cols))
  const columns = cols.map((w) => w * fit)
  const lefts = columns.map((_, i) => PAGE.margin + total(columns.slice(0, i)))
  const tableWidth = total(columns)
  const numeric = report.header.map((_, i) => sample.some((r) => typeof r[i] === 'number') && sample.every((r) => r[i] === null || typeof r[i] === 'number'))

  const text = (x: number, y: number, value: string, size = SIZE) =>
    value ? `BT /F1 ${size} Tf ${x.toFixed(2)} ${y.toFixed(2)} Td <${hex(value)}> Tj ET\n` : ''
  const rowOps = (values: string[], y: number, head: boolean): [string, number] => {
    const lines = values.map((t, i) => wrap(t, columns[i] - PAD * 2))
    const height = Math.max(1, ...lines.map((l) => l.length)) * LINE + PAD
    let ops = head ? `0.92 g ${PAGE.margin} ${(y - height).toFixed(2)} ${tableWidth.toFixed(2)} ${height.toFixed(2)} re f 0 g\n` : ''
    lines.forEach((cell, i) =>
      cell.forEach((l, n) => {
        const x = numeric[i] && !head ? lefts[i] + columns[i] - PAD - measure(l) : lefts[i] + PAD
        ops += text(x, y - LINE * (n + 1) + 1.5, l)
      }),
    )
    ops += `${PAGE.margin} ${(y - height).toFixed(2)} m ${(PAGE.margin + tableWidth).toFixed(2)} ${(y - height).toFixed(2)} l S\n`
    return [ops, height]
  }

  const pages: Uint8Array[] = []
  let ops = ''
  let y = 0
  const startPage = () => {
    ops = '0.4 w 0.75 G 0 g\n'
    y = PAGE.h - PAGE.margin
    if (!pages.length) {
      ops += text(PAGE.margin, y - 14, report.title, 14)
      y -= 22
      for (const line of wrap(subtitle, space)) {
        ops += text(PAGE.margin, y - 8, line)
        y -= LINE + 1
      }
      y -= 6
    }
    const [head, height] = rowOps(report.header, y, true)
    ops += head
    y -= height
  }
  const bottom = PAGE.margin + 14
  startPage()
  const flush = () => pages.push(zlibSync(strToU8(ops), { level: 4 }))
  for (const row of report.rows) {
    const [body, height] = rowOps(row.map(show), y, false)
    if (y - height < bottom) {
      flush()
      // Let the browser breathe: a long report takes seconds.
      if (pages.length % 25 === 0) await new Promise((r) => setTimeout(r))
      startPage()
      const [again, h] = rowOps(row.map(show), y, false)
      ops += again
      y -= h
      continue
    }
    ops += body
    y -= height
  }
  flush()
  // The number of pages is known only now, so each page gets it as a second small stream.
  const labels = pages.map((_, i) => {
    const label = `Страница ${i + 1} из ${pages.length}`
    return strToU8(text(PAGE.w - PAGE.margin - measure(label), PAGE.margin - 4, label))
  })

  // File assembly: numbered objects, then the table of their offsets.
  const chunks: Uint8Array[] = []
  const offsets: number[] = []
  let size = 0
  const put = (part: string | Uint8Array) => {
    const bytes = typeof part === 'string' ? strToU8(part) : part
    chunks.push(bytes)
    size += bytes.length
  }
  const object = (id: number, dict: string, stream?: Uint8Array) => {
    offsets[id] = size
    put(`${id} 0 obj\n${stream ? dict.replace(/>>$/, `/Length ${stream.length}>>`) : dict}\n`)
    if (stream) {
      put('stream\n')
      put(stream)
      put('\nendstream\n')
    }
    put('endobj\n')
  }
  const k = (n: number) => Math.round((n * 1000) / em)
  const glyphs = [...used].sort((a, b) => a[0] - b[0])
  const u16 = (n: number) => n.toString(16).padStart(4, '0')
  const maps: string[] = []
  for (let i = 0; i < glyphs.length; i += 100) {
    const part = glyphs.slice(i, i + 100)
    maps.push(`${part.length} beginbfchar\n${part.map(([g, c]) => `<${u16(g)}> <${u16(c > 0xffff ? 0x3f : c)}>`).join('\n')}\nendbfchar`)
  }
  const toUnicode = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /R def /CMapType 2 def
1 begincodespacerange <0000> <ffff> endcodespacerange
${maps.join('\n')}
endcmap CMapName currentdict /CMap defineresource pop end end`

  put('%PDF-1.5\n%\u00e2\u00e3\n')
  const first = 8
  object(1, '<</Type/Catalog/Pages 2 0 R/Lang(ru)>>')
  object(2, `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${first + i * 3} 0 R`).join(' ')}]>>`)
  object(3, '<</Type/Font/Subtype/Type0/BaseFont/DejaVuSans/Encoding/Identity-H/DescendantFonts[4 0 R]/ToUnicode 7 0 R>>')
  object(
    4,
    `<</Type/Font/Subtype/CIDFontType2/BaseFont/DejaVuSans/CIDSystemInfo<</Registry(Adobe)/Ordering(Identity)/Supplement 0>>/FontDescriptor 5 0 R/CIDToGIDMap/Identity/W[${glyphs.map(([g]) => `${g}[${k(font.width(g))}]`).join('')}]>>`,
  )
  object(
    5,
    `<</Type/FontDescriptor/FontName/DejaVuSans/Flags 32/FontBBox[${font.bbox.map(k).join(' ')}]/ItalicAngle 0/Ascent ${k(font.ascent)}/Descent ${k(font.descent)}/CapHeight 729/StemV 80/FontFile2 6 0 R>>`,
  )
  object(6, `<</Filter/FlateDecode/Length1 ${font.data.length}>>`, zlibSync(font.data))
  object(7, '<</Filter/FlateDecode>>', zlibSync(strToU8(toUnicode)))
  pages.forEach((content, i) => {
    const id = first + i * 3
    object(id, `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${PAGE.w} ${PAGE.h}]/Resources<</Font<</F1 3 0 R>>>>/Contents[${id + 1} 0 R ${id + 2} 0 R]>>`)
    object(id + 1, '<</Filter/FlateDecode>>', content)
    object(id + 2, '<<>>', labels[i])
  })
  const xref = size
  put(`xref\n0 ${offsets.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`)
  put(`trailer\n<</Size ${offsets.length}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`)

  const file = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    file.set(c, at)
    at += c.length
  }
  return file
}
