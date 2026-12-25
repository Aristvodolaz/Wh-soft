import { unzipSync, strFromU8 } from 'fflate'
import { buildXlsx } from '../lib/export-xlsx'

describe('buildXlsx', () => {
  it('writes a zip with the parts Excel needs and the given cells', () => {
    const bytes = buildXlsx('Товары', ['Название', 'Остаток'], [['Кофе & чай <1>', 5]])
    const parts = unzipSync(bytes)

    expect(Object.keys(parts).sort()).toEqual(
      ['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml'].sort(),
    )
    const sheet = strFromU8(parts['xl/worksheets/sheet1.xml'])
    expect(sheet).toContain('<c r="A1" t="inlineStr"><is><t xml:space="preserve">Название</t></is></c>')
    expect(sheet).toContain('<c r="B2"><v>5</v></c>')
    // user text is escaped, so it cannot break the XML
    expect(sheet).toContain('Кофе &amp; чай &lt;1&gt;')
    expect(strFromU8(parts['xl/workbook.xml'])).toContain('name="Товары"')
  })

  it('uses two-letter column names past Z', () => {
    const header = Array.from({ length: 28 }, (_, i) => `c${i}`)
    const sheet = strFromU8(unzipSync(buildXlsx('S', header, []))['xl/worksheets/sheet1.xml'])
    expect(sheet).toContain('r="AA1"')
    expect(sheet).toContain('<dimension ref="A1:AB1"/>')
  })
})
