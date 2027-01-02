import { lineByCode } from '../line-by-code'

const line = (sku: string, pickedQuantity = 0, barcode: string | null = null) => ({
  product: { sku, barcode },
  requestedQuantity: 2,
  pickedQuantity,
})

describe('lineByCode', () => {
  it('finds an article saved with spaces, but an exact one first', () => {
    const [old, exact] = [line(' A-1 '), line('A-1')]
    expect(lineByCode([old], 'A-1')).toBe(old)
    expect(lineByCode([old, exact], 'A-1')).toBe(exact)
    expect(lineByCode([old], 'A-2')).toBeUndefined()
  })

  it('takes the open line, and a box code for the EAN-13', () => {
    const [done, open] = [line('B', 2, '4600000000008'), line('B', 1, '4600000000008')]
    expect(lineByCode([done, open], '04600000000008')).toBe(open)
    expect(lineByCode([done], 'B')).toBe(done)
  })
})
