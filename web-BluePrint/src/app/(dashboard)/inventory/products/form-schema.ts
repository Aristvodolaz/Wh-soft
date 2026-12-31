import { z } from 'zod'
import { ProductUnit } from '@/entities/inventory/types'

/** Stock is counted in whole units. An emptied number field is «not set»: Number('') would save it as 0. */
const emptyIsUnset = (value: unknown) => (value === '' ? undefined : value)
const optionalNumber = z.preprocess(emptyIsUnset, z.coerce.number().min(0).optional())
const optionalQuantity = z.preprocess(emptyIsUnset, z.coerce.number().int('Введите целое число').min(0).optional())

export const createSchema = z.object({
  sku: z.string().min(1, 'Обязательное поле').max(100),
  name: z.string().min(1, 'Обязательное поле').max(255),
  description: z.string().optional(),
  barcode: z.string().optional(),
  unit: z.nativeEnum(ProductUnit).default(ProductUnit.PIECE),
  minStockLevel: optionalQuantity,
  maxStockLevel: optionalQuantity,
  weight: optionalNumber,
})
