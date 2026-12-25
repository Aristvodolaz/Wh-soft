import { activeHref, deniedStatus, trialDaysLeft } from '../components/micro-shell'
import { errorMessage, operationLabel, parseWholeNumber, signedQuantity } from '../lib/format'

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

describe('errorMessage for subscription refusals', () => {
  const refusal = (code: string, subscriptionStatus: string) => ({ response: { data: { code, message: 'English text', details: { subscriptionStatus } } } })

  it('explains read-only and expired access in Russian', () => {
    expect(errorMessage(refusal('SUBSCRIPTION_READ_ONLY', 'READ_ONLY'))).toMatch(/Только чтение/)
    expect(errorMessage(refusal('SUBSCRIPTION_READ_ONLY', 'EXPIRED'))).toMatch(/истёк/)
  })

  it('explains a blocked organisation and keeps other server messages', () => {
    expect(errorMessage(refusal('SUBSCRIPTION_SUSPENDED', 'SUSPENDED'))).toMatch(/ограничен/)
    expect(errorMessage({ response: { data: { message: 'Товар не найден' } } })).toBe('Товар не найден')
  })
})

describe('subscription notice helpers', () => {
  it('reads the status from a subscription refusal only', () => {
    const refusal = { response: { data: { code: 'SUBSCRIPTION_SUSPENDED', details: { subscriptionStatus: 'SUSPENDED' } } } }
    expect(deniedStatus(refusal)).toBe('SUSPENDED')
    expect(deniedStatus({ response: { data: { code: 'RESOURCE_NOT_FOUND' } } })).toBeUndefined()
    expect(deniedStatus(null)).toBeUndefined()
  })

  it('counts whole days left of the trial', () => {
    const now = Date.parse('2026-12-21T10:00:00Z')
    expect(trialDaysLeft('2026-12-28T10:00:00Z', now)).toBe(7)
    expect(trialDaysLeft('2026-12-21T12:00:00Z', now)).toBe(1)
    expect(trialDaysLeft(null, now)).toBeUndefined()
  })
})
