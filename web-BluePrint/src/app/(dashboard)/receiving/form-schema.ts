import { z } from 'zod'

export const addItemSchema = z.object({
  productId: z.string().min(1, 'Выберите товар'),
  requestedQuantity: z.coerce.number().min(1),
})
