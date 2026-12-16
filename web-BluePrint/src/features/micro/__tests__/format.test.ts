import { activeHref } from '../components/micro-shell'
import { operationLabel, parseWholeNumber, signedQuantity } from '../lib/format'

describe('parseWholeNumber', () => {
  it.each([['10', 0, 10], [' 5 ', 1, 5], ['0', 0, 0]])('accepts %j', (raw, min, expected) => {
    expect(parseWholeNumber(raw, min)).toBe(expected)
  })
  it.each([['1.5'], ['1,5'], ['1e3'], ['-2'], [''], ['abc'], ['1000001']])('rejects %j', (raw) => {
    expect(parseWholeNumber(raw)).toBeNull()
  })
  it('enforces the minimum', () => expect(parseWholeNumber('0', 1)).toBeNull())
})

describe('movement text', () => {
  it('labels the opening balance and signs direction in text', () => {
    expect(operationLabel({ type: 'INBOUND', isOpeningBalance: true })).toBe('Начальный остаток')
    expect(signedQuantity({ type: 'OUTBOUND', quantity: 3 })).toBe('−3')
    expect(signedQuantity({ type: 'INBOUND', quantity: 5 })).toBe('+5')
  })
})

describe('activeHref', () => {
  it('keeps the parent item current on a child route', () => {
    expect(activeHref('/micro')).toBe('/micro')
    expect(activeHref('/micro/inventory/new')).toBe('/micro/inventory')
    expect(activeHref('/micro/history')).toBe('/micro/history')
  })
})
