import { importSchema } from '../form-schema'

const row = { sku: 'A-1', name: 'Коробка' }

it('puts the size of a CSV row where the product card and the cell check read it', () => {
  expect(importSchema.parse({ ...row, length: '30', width: '20.5', height: '10' })).toMatchObject({
    sku: 'A-1',
    attributes: { dimensions: { length: 30, width: 20.5, height: 10 } },
  })
})

it('takes a row without a size and refuses a part of it', () => {
  expect(importSchema.parse({ ...row, length: '', width: '', height: '' })).not.toHaveProperty('attributes')
  expect(importSchema.safeParse({ ...row, length: '30', width: '20' }).error?.issues[0].message).toMatch(/все три/)
  expect(importSchema.safeParse({ ...row, length: '30', width: '0', height: '10' }).success).toBe(false)
  expect(importSchema.safeParse({ ...row, length: '30', width: '20,5', height: '10' }).success).toBe(false)
})
