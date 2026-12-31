/**
 * Table report as a real .xls file: BIFF8 records in an OLE2 (compound file) container, one sheet, bold header.
 * Everything from the user goes in as shared strings, so Excel never runs it as a formula.
 * Specifications: [MS-XLS] and [MS-CFB].
 */
type Cell = string | number | null

export const XLS_LIMITS = { rows: 65_536, columns: 256, text: 32_767 }

/** The report does not fit the format. The message is shown to the user. */
export class XlsLimitError extends Error {}

const MAX_RECORD = 8224
const SECTOR = 512
const FREE = 0xffffffff
const END_OF_CHAIN = 0xfffffffe
const XF = { text: 15, bold: 16, date: 17, dateTime: 18 }

/** Little-endian output that grows on demand. */
class Bytes {
  private data = new Uint8Array(1 << 16)
  private view = new DataView(this.data.buffer)
  size = 0

  /** Call it before touching data or view: it may replace both. New room is zeros. */
  private room(n: number): number {
    if (this.size + n > this.data.length) {
      const next = new Uint8Array(Math.max(this.data.length * 2, this.size + n))
      next.set(this.data)
      this.data = next
      this.view = new DataView(next.buffer)
    }
    const at = this.size
    this.size += n
    return at
  }
  u8(...values: number[]) {
    for (const v of values) {
      const at = this.room(1)
      this.view.setUint8(at, v)
    }
  }
  u16(...values: number[]) {
    for (const v of values) {
      const at = this.room(2)
      this.view.setUint16(at, v, true)
    }
  }
  u32(...values: number[]) {
    for (const v of values) {
      const at = this.room(4)
      this.view.setUint32(at, v, true)
    }
  }
  f64(value: number) {
    const at = this.room(8)
    this.view.setFloat64(at, value, true)
  }
  utf16(text: string, from = 0, to = text.length) {
    for (let i = from; i < to; i++) this.u16(text.charCodeAt(i))
  }
  bytes(part: Uint8Array) {
    const at = this.room(part.length)
    this.data.set(part, at)
  }
  zeros(n: number) {
    this.room(n)
  }
  setU16(at: number, value: number) {
    this.view.setUint16(at, value, true)
  }
  setU32(at: number, value: number) {
    this.view.setUint32(at, value, true)
  }
  result() {
    return this.data.subarray(0, this.size)
  }
}

/** "31.12.2026" or "31.12.2026 23:59" as the day number of Excel: wall-clock time, no time zone of the browser. */
export function excelDate(text: string): number | null {
  const m = /^(\d\d)\.(\d\d)\.(\d{4})(?: (\d\d):(\d\d))?$/.exec(text)
  if (!m) return null
  const [day, month, year, hour, minute] = m.slice(1).map((v) => Number(v ?? 0))
  const at = Date.UTC(year, month - 1, day, hour, minute)
  const serial = (at - Date.UTC(1899, 11, 30)) / 86_400_000
  // Excel counts a day that never was, 29.02.1900: before it the numbers differ, so the text stays.
  return new Date(at).getUTCDate() === day && serial >= 61 ? serial : null
}

export function buildXls(report: { title: string; header: string[]; rows: Cell[][]; dates?: number[] }): Uint8Array {
  const { header, rows } = report
  const say = (n: number) => n.toLocaleString('ru-RU')
  if (rows.length + 1 > XLS_LIMITS.rows) {
    throw new XlsLimitError(
      `В файл XLS помещается ${say(XLS_LIMITS.rows)} строк вместе с заголовком, в отчёте ${say(rows.length + 1)}. Скачайте XLSX`,
    )
  }
  if (header.length > XLS_LIMITS.columns) {
    throw new XlsLimitError(
      `В файл XLS помещается ${XLS_LIMITS.columns} столбцов, в отчёте ${say(header.length)}. Скачайте XLSX`,
    )
  }
  const strings = new Map<string, number>()
  let used = 0
  const stringId = (text: string, row: number): number => {
    if (text.length > XLS_LIMITS.text) {
      throw new XlsLimitError(
        `Текст в строке ${say(row + 1)} длиннее ${say(XLS_LIMITS.text)} знаков: в XLS он не поместится. Скачайте CSV`,
      )
    }
    used++
    let id = strings.get(text)
    if (id === undefined) strings.set(text, (id = strings.size))
    return id
  }

  const dates = new Set(report.dates)
  const widths = header.map((h) => h.length)
  const table = new Bytes()
  const put = (row: number, col: number, value: Cell, bold = false) => {
    if (value === null || value === '') return
    const serial = !bold && typeof value === 'string' && dates.has(col) ? excelDate(value) : null
    widths[col] = Math.max(widths[col], Math.min(String(value).length, 60))
    if (serial !== null || typeof value === 'number') {
      const xf = serial === null ? XF.text : String(value).length > 10 ? XF.dateTime : XF.date
      table.u16(0x0203, 14, row, col, xf)
      table.f64(serial ?? (value as number))
    } else {
      table.u16(0x00fd, 10, row, col, bold ? XF.bold : XF.text)
      table.u32(stringId(value, row))
    }
  }
  header.forEach((text, col) => put(0, col, text, true))
  rows.forEach((row, r) => row.forEach((value, col) => put(r + 1, col, value)))

  const book = new Bytes()
  const record = (id: number, write: () => void) => {
    book.u16(id, 0)
    const from = book.size
    write()
    book.setU16(from - 2, book.size - from)
  }
  const bof = (type: number) =>
    record(0x0809, () => {
      book.u16(0x0600, type, 0x0dbb, 0x07cc)
      book.u32(0, 6)
    })
  const shortText = (text: string) => {
    book.u8(text.length, 1)
    book.utf16(text)
  }

  bof(0x0005)
  record(0x0042, () => book.u16(1200)) // UTF-16
  record(0x003d, () => book.u16(0, 0, 0x4000, 0x2000, 0x38, 0, 0, 1, 600))
  record(0x0022, () => book.u16(0)) // days are counted from 1900
  // Excel expects at least four fonts; the second one is bold.
  for (const weight of [400, 700, 400, 400]) {
    record(0x0031, () => {
      book.u16(200, 0, 0x7fff, weight, 0)
      book.u8(0, 2, 0, 0)
      shortText('Arial')
    })
  }
  const formats = ['dd\\.mm\\.yyyy', 'dd\\.mm\\.yyyy\\ hh:mm']
  formats.forEach((format, i) =>
    record(0x041e, () => {
      book.u16(164 + i, format.length)
      book.u8(1)
      book.utf16(format)
    }),
  )
  // Fifteen style formats that Excel requires, then the cell formats in the order of XF.
  const cellFormats = [[0, 0], [1, 0], [0, 164], [0, 165]]
  for (const [font, format, style] of [...Array.from({ length: 15 }, () => [0, 0, 1]), ...cellFormats]) {
    record(0x00e0, () => {
      book.u16(font, format, style ? 0xfff5 : 0x0001)
      book.u8(0x20, 0, 0, style ? 0 : 0x0c)
      book.u32(0, 0)
      book.u16(0x20c0)
    })
  }
  record(0x0293, () => {
    book.u16(0x8000)
    book.u8(0, 0xff)
  })
  let sheetAt = 0
  record(0x0085, () => {
    sheetAt = book.size
    book.u32(0)
    book.u16(0)
    shortText(report.title.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31))
  })

  // Shared strings. A record holds 8224 bytes; a longer text goes on in a CONTINUE record after a flag byte.
  let start = book.size + 4
  const next = () => {
    book.setU16(start - 2, book.size - start)
    book.u16(0x003c, 0)
    start = book.size
  }
  book.u16(0x00fc, 0)
  book.u32(used, strings.size)
  for (const text of strings.keys()) {
    if (book.size - start + 3 > MAX_RECORD) next()
    book.u16(text.length)
    book.u8(1)
    for (let at = 0; at < text.length; ) {
      const fits = (MAX_RECORD - (book.size - start)) >> 1
      if (fits < 1) {
        next()
        book.u8(1)
        continue
      }
      const end = Math.min(text.length, at + fits)
      book.utf16(text, at, end)
      at = end
    }
  }
  book.setU16(start - 2, book.size - start)
  record(0x000a, () => undefined)

  book.setU32(sheetAt, book.size)
  bof(0x0010)
  widths.forEach((width, col) => record(0x007d, () => book.u16(col, col, (width + 2) * 256, XF.text, 0, 0)))
  record(0x0200, () => {
    book.u32(0, rows.length + 1)
    book.u16(0, header.length, 0)
  })
  book.bytes(table.result())
  record(0x023e, () => {
    book.u16(0x06b6, 0, 0)
    book.u32(64)
    book.u16(0, 0)
    book.u32(0)
  })
  record(0x000a, () => undefined)
  return compoundFile(book.result())
}

/** OLE2 container with the single stream "Workbook": header, stream, directory, sector table and its index. */
function compoundFile(stream: Uint8Array): Uint8Array {
  // A stream below 4096 bytes would need the separate table of small streams, so it is padded.
  const size = Math.max(stream.length, 4096)
  const streamSectors = Math.ceil(size / SECTOR)
  let fat = 0
  let index = 0
  for (let before = -1; before !== fat + index; ) {
    before = fat + index
    fat = Math.ceil((streamSectors + 1 + fat + index) / 128)
    index = Math.ceil(Math.max(0, fat - 109) / 127)
  }
  const directory = streamSectors
  const fatAt = directory + 1
  const indexAt = fatAt + fat
  const fatIds = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => (from + i < fat ? fatAt + from + i : FREE))

  const out = new Bytes()
  out.u8(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)
  out.zeros(16)
  out.u16(0x003e, 3, 0xfffe, 9, 6)
  out.zeros(10)
  out.u32(fat, directory, 0, 4096, END_OF_CHAIN, 0, index ? indexAt : END_OF_CHAIN, index, ...fatIds(0, 109))

  out.bytes(stream)
  out.zeros(streamSectors * SECTOR - stream.length)

  const entry = (name: string, type: number, child: number, first: number, length: number) => {
    const at = out.size
    out.utf16(name)
    out.zeros(64 - name.length * 2)
    out.u16(name ? name.length * 2 + 2 : 0)
    out.u8(type, 1)
    out.u32(FREE, FREE, child)
    out.zeros(at + 116 - out.size)
    out.u32(first, length, 0)
  }
  entry('Root Entry', 5, 1, END_OF_CHAIN, 0)
  entry('Workbook', 2, FREE, 0, size)
  entry('', 0, FREE, 0, 0)
  entry('', 0, FREE, 0, 0)

  for (let i = 0; i < streamSectors; i++) out.u32(i + 1 < streamSectors ? i + 1 : END_OF_CHAIN)
  out.u32(END_OF_CHAIN)
  for (let i = 0; i < fat; i++) out.u32(0xfffffffd)
  for (let i = 0; i < index; i++) out.u32(0xfffffffc)
  for (let i = indexAt + index; i < fat * 128; i++) out.u32(FREE)

  for (let i = 0; i < index; i++) {
    out.u32(...fatIds(109 + i * 127, 127), i + 1 < index ? indexAt + i + 1 : END_OF_CHAIN)
  }
  return out.result()
}
