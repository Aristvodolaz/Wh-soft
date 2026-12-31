import { z } from 'zod'
import '../zod-ru'
import { createSchema } from '@/app/(dashboard)/inventory/products/form-schema'

const text = (schema: z.ZodType, value: unknown) => schema.safeParse(value).error?.issues[0].message

it('explains form errors in Russian and keeps the texts of a schema', () => {
  expect(text(z.string().min(1), '')).toBe('Заполните поле')
  expect(text(z.coerce.number().min(1), '0')).toBe('Не меньше 1')
  expect(text(z.coerce.number(), 'abc')).toBe('Введите число')
  expect(text(z.string().email(), 'x')).toBe('Укажите правильный адрес почты')
  expect(text(z.string().max(3), 'long text')).toBe('Не длиннее 3 знаков')
  expect(text(z.string().min(1, 'Выберите склад'), '')).toBe('Выберите склад')
})

it('an empty stock limit of a product is «not set», not zero', () => {
  const parsed = createSchema.parse({ sku: 'A', name: 'B', minStockLevel: '', maxStockLevel: '5', weight: '' })
  expect(parsed).toMatchObject({ minStockLevel: undefined, maxStockLevel: 5, weight: undefined })
})
