import { MovementType } from '@/entities/inventory/types'
import { movementQuantity } from '../movement-history'

it('signs a quantity only when the stock grew or fell', () => {
  const text = (type: MovementType, notes?: string) => movementQuantity({ type, quantity: 5, notes })
  expect(text(MovementType.INBOUND)).toBe('+5')
  expect(text(MovementType.DAMAGED)).toBe('−5')
  expect(text(MovementType.TRANSFER)).toBe('5')
  expect(text(MovementType.ADJUSTMENT, 'before=22;after=17;reason=Пересчёт')).toBe('22 → 17')
  expect(text(MovementType.ADJUSTMENT)).toBe('5')
})
