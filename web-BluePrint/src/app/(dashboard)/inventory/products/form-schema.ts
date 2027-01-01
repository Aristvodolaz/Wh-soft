import { z } from 'zod'
import { ProductUnit } from '@/entities/inventory/types'

/** Stock is counted in whole units. An emptied number field is «not set»: Number('') would save it as 0. */
const emptyIsUnset = (value: unknown) => (value === '' ? undefined : value)
const optionalNumber = z.preprocess(emptyIsUnset, z.coerce.number().min(0).optional())
const optionalQuantity = z.preprocess(emptyIsUnset, z.coerce.number().int('Введите целое число').min(0).optional())

export const createSchema = z.object({
  sku: z.string().trim().min(1, 'Обязательное поле').max(100),
  name: z.string().trim().min(1, 'Обязательное поле').max(255),
  description: z.string().optional(),
  barcode: z.string().optional(),
  unit: z.nativeEnum(ProductUnit).default(ProductUnit.PIECE),
  minStockLevel: optionalQuantity,
  maxStockLevel: optionalQuantity,
  weight: optionalNumber,
})

/** Excel with Russian settings writes a fraction as «1,5». */
const decimalComma = (value: unknown) => emptyIsUnset(typeof value === 'string' ? value.trim().replace(',', '.') : value)
const side = z.preprocess(decimalComma, z.coerce.number().min(0.1).max(10_000).optional())

/** «This side up»: such goods are never laid on their side in a cell or a vehicle. Excel writes a flag as ИСТИНА. */
const yesNo = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim().toLowerCase() : value) || undefined,
  z
    .enum(['да', 'нет', 'истина', 'ложь', 'true', 'false', '1', '0'], { message: 'Введите «да» или «нет»' })
    .optional()
    .transform((value) => ['да', 'истина', 'true', '1'].includes(value ?? '')),
)

/** A row of the CSV file: the product and its size in centimetres, all three sides or none. */
export const importSchema = createSchema
  .extend({ weight: z.preprocess(decimalComma, z.coerce.number().min(0).optional()), length: side, width: side, height: side, thisSideUp: yesNo })
  .superRefine(({ length, width, height }, ctx) => {
    const known = [length, width, height].filter((value) => value !== undefined).length
    if (known % 3) ctx.addIssue({ code: 'custom', path: ['length, width, height'], message: 'Укажите все три размера или ни одного' })
  })
  .transform(({ length, width, height, thisSideUp, ...product }) => {
    const attributes = { ...(length !== undefined && { dimensions: { length, width, height } }), ...(thisSideUp && { thisSideUp }) }
    return Object.keys(attributes).length ? { ...product, attributes } : product
  })
