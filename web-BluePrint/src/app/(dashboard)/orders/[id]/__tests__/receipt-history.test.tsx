import { screen } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import { ordersApi } from '@/features/orders/api/orders-api'
import type { OrderReceipt } from '@/entities/order/types'
import { ReceiptHistory, receiptResult } from '../receipt-history'

const receipt = (part: Partial<OrderReceipt>): OrderReceipt => ({
  id: 'r', orderItemId: 'l', sku: 'M-1', productName: 'Молоко', expectedQuantity: 10, accepted: 10, discrepancy: 0,
  closesLine: false, note: null, lotNumber: null, serialNumber: null, expiryDate: null, performedByName: null, createdAt: null,
  ...part,
})

afterEach(() => jest.restoreAllMocks())

it('names a part, a shortage, a surplus and a refusal', () => {
  const label = (part: Partial<OrderReceipt>) => receiptResult(receipt(part)).label
  expect(label({})).toBe('Принято полностью')
  expect(label({ accepted: 6, discrepancy: 4 })).toBe('Принято частично, осталось: 4')
  expect(label({ accepted: 6, discrepancy: 4, closesLine: true })).toBe('Недостача: 4')
  expect(label({ accepted: 12, discrepancy: -2 })).toBe('Излишек: 2')
  expect(label({ accepted: 0, discrepancy: 4, note: 'Ячейка занята' })).toBe('Отказ, не принято: 4')
})

it('shows who, what lot and why; an old row without time says so', async () => {
  jest.spyOn(ordersApi, 'receipts').mockResolvedValue([
    receipt({ id: 'r1', lotNumber: 'L-7', performedByName: 'Анна Главная', createdAt: '2026-12-31T10:00:00Z' }),
    receipt({ id: 'r2', accepted: 0, discrepancy: 4, note: 'Ячейка занята' }),
  ])
  render(<ReceiptHistory orderId="o-1" enabled />)
  expect(await screen.findByText('Анна Главная')).toBeInTheDocument()
  expect(screen.getByText('M-1 · партия L-7')).toBeInTheDocument()
  expect(screen.getByText('Причина: Ячейка занята')).toBeInTheDocument()
  expect(screen.getByText('Время не записано')).toBeInTheDocument()
})

it('asks nothing when the role has no access', () => {
  const receipts = jest.spyOn(ordersApi, 'receipts')
  render(<ReceiptHistory orderId="o-1" enabled={false} />)
  expect(receipts).not.toHaveBeenCalled()
})
