import { z } from 'zod'
import { ProductUnit } from '@/entities/inventory/types'

export const createSchema = z.object({
  sku: z.string().min(1, 'Обязательное поле').max(100),
  name: z.string().min(1, 'Обязательное поле').max(255),
  description: z.string().optional(),
  barcode: z.string().optional(),
  unit: z.nativeEnum(ProductUnit).default(ProductUnit.PIECE),
  minStockLevel: z.coerce.number().min(0).optional(),
  maxStockLevel: z.coerce.number().min(0).optional(),
  weight: z.coerce.number().min(0).optional(),
})
