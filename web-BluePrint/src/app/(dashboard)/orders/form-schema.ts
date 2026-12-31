import { z } from 'zod'
import { OrderType } from '@/entities/order/types'

export const createSchema = z.object({
  warehouseId: z.string().min(1, 'Выберите склад'),
  type: z.nativeEnum(OrderType).default(OrderType.OUTBOUND),
  orderNumber: z.string().optional(),
  customerName: z.string().optional(),
  customerEmail: z.string().email().optional().or(z.literal('')),
  notes: z.string().optional(),
  priority: z.coerce.number().min(1).max(10).default(5),
})
