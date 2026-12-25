import { z } from 'zod'
import { MovementType } from '@/entities/inventory/types'

export const moveSchema = z.object({
  inventoryItemId: z.string().min(1, 'Укажите позицию'),
  fromCellId: z.string().optional(),
  toCellId: z.string().optional(),
  type: z.nativeEnum(MovementType).default(MovementType.TRANSFER),
  quantity: z.coerce.number().min(1),
  notes: z.string().optional(),
})
