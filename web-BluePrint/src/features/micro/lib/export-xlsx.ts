import { zipSync, strToU8 } from 'fflate'
import { microApi, type AbcXyzItem, type MicroMovement, type MicroProduct } from '../api/micro-api'
import { formatDateTime, operationLabel, signedQuantity, STATUS_LABEL, UNIT_LABEL } from './format'

type Cell = string | number

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Column letters for A..Z, AA.. : enough for any realistic export width. */
function colName(index: number): string {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}

/** Builds a single-sheet .xlsx file (Office Open XML) with inline strings. No external writer needed. */
export function buildXlsx(sheetName: string, header: string[], rows: Cell[][]): Uint8Array {
  const all = [header, ...rows]
  const sheetRows = all
    .map((row, r) => {
      const cells = row
        .map((value, c) => {
          const ref = `${colName(c)}${r + 1}`
          return typeof value === 'number'
            ? `<c r="${ref}"><v>${value}</v></c>`
            : `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(String(value))}</t></is></c>`
        })
        .join('')
      return `<row r="${r + 1}">${cells}</row>`
    })
    .join('')
  const lastRef = `${colName(Math.max(header.length - 1, 0))}${all.length}`

  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '</Types>',
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>',
    ),
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets><sheet name="${esc(sheetName.slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '</Relationships>',
    ),
    'xl/worksheets/sheet1.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        `<dimension ref="A1:${lastRef}"/>` +
        `<sheetData>${sheetRows}</sheetData></worksheet>`,
    ),
  }
  return zipSync(files)
}

function download(bytes: Uint8Array, fileName: string) {
  const blob = new Blob([bytes as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fileName
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

const stamp = () => new Date().toISOString().slice(0, 10)

/** Loads every product page, not just the first 200 shown on screen. */
async function allProducts(): Promise<MicroProduct[]> {
  const items: MicroProduct[] = []
  for (let offset = 0; ; offset += 200) {
    const page = await microApi.listProducts({ limit: 200, offset })
    items.push(...page.items)
    if (page.items.length < 200 || items.length >= page.total) return items
  }
}

/** Loads the whole operation history by following the server cursor. */
async function allMovements(): Promise<MicroMovement[]> {
  const items: MicroMovement[] = []
  let cursor: string | undefined
  do {
    const page = await microApi.history({ cursor, limit: 200 })
    items.push(...page.items)
    cursor = page.nextCursor ?? undefined
  } while (cursor)
  return items
}

export async function exportProductsXlsx(): Promise<number> {
  const products = await allProducts()
  const rows: Cell[][] = products.map((p) => [
    p.name,
    p.sku,
    p.barcode ?? '',
    UNIT_LABEL[p.unit] ?? p.unit,
    p.quantity,
    p.reserved,
    p.available,
    p.lowStockThreshold,
    STATUS_LABEL[p.status],
    formatDateTime(p.createdAt),
  ])
  const header = ['Название', 'Артикул', 'Штрихкод', 'Ед.', 'Остаток', 'Резерв', 'Доступно', 'Порог «мало»', 'Статус', 'Создан']
  download(buildXlsx('Товары', header, rows), `товары-${stamp()}.xlsx`)
  return products.length
}

export async function exportOperationsXlsx(): Promise<number> {
  const movements = await allMovements()
  const rows: Cell[][] = movements.map((m) => [
    formatDateTime(m.createdAt),
    operationLabel(m),
    m.productName,
    m.sku,
    signedQuantity(m),
    m.reason ?? '',
    m.performedByName ?? '',
  ])
  const header = ['Дата и время', 'Операция', 'Товар', 'Артикул', 'Количество', 'Причина / комментарий', 'Кто выполнил']
  download(buildXlsx('Операции', header, rows), `операции-${stamp()}.xlsx`)
  return movements.length
}

export function exportAnalysisXlsx(items: AbcXyzItem[]): number {
  const rows: Cell[][] = items.map((i) => [i.name, i.sku, i.total, i.weeklyAverage, i.share, i.cumulativeShare, i.abc, i.cv, i.xyz])
  const header = ['Товар', 'Артикул', 'Отгружено за 12 нед.', 'В неделю (среднее)', 'Доля', 'Накопленная доля', 'ABC', 'Коэф. вариации', 'XYZ']
  download(buildXlsx('ABC-XYZ', header, rows), `abc-xyz-${stamp()}.xlsx`)
  return items.length
}
