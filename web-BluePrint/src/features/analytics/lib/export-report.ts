import Papa from 'papaparse'
import type { Report } from '@/entities/analytics/types'
import { buildXlsx } from '@/features/micro/lib/export-xlsx'
import { buildXls } from './export-xls'

/** Papa's own rule misses such a text when it has a second line. */
const FORMULA = /^(?!-\d+,\d+$)[=+\-@\t\r\n]/

/** Rows for a file: no nulls, and none of the control characters that make Excel refuse the file. */
const cells = (report: Report) =>
  report.rows.map((row) =>
    // eslint-disable-next-line no-control-regex
    row.map((v) => (typeof v === 'number' ? v : (v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ''))),
  )

/** Rows where every word of the filter is found in some column, in any case. */
export function filterRows(rows: Report['rows'], filter: string): Report['rows'] {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return rows
  return rows.filter((row) => {
    const text = row.map((v) => v ?? '').join('\n').toLowerCase()
    return words.every((w) => text.includes(w))
  })
}

/** Russian Excel reads 1.12 as the first of December. */
const decimalComma = (value: string | number | null) =>
  typeof value === 'number' && !Number.isInteger(value) ? String(value).replace('.', ',') : value

/** BOM and ';' so that Russian Excel opens it as a table; text that looks like a formula is escaped. */
export const toCsv = (report: Report) =>
  '\ufeff' + Papa.unparse(
    { fields: report.header, data: cells(report).map((row) => row.map(decimalComma)) },
    { delimiter: ';', escapeFormulae: FORMULA },
  )

export const toXlsx = (report: Report) => buildXlsx(report.title, report.header, cells(report))

export const toXls = (report: Report) => buildXls({ ...report, rows: cells(report) })

/** The library and the font load only when someone asks for a PDF. */
export async function toPdf(report: Report, subtitle: string): Promise<Uint8Array> {
  const [{ buildReportPdf }, font] = await Promise.all([import('./report-pdf'), fetch('/fonts/dejavu-sans-report.ttf')])
  if (!font.ok) throw new Error(`Font request failed: ${font.status}`)
  return buildReportPdf(report, subtitle, new Uint8Array(await font.arrayBuffer()))
}

export function saveFile(content: string | Uint8Array, name: string) {
  const url = URL.createObjectURL(new Blob([content as BlobPart]))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}
