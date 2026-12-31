import { z } from 'zod'

export const moveSchema = z.object({
  toCell: z.string().trim().min(1, 'Укажите ячейку'),
  quantity: z.coerce.number().int('Введите целое число').min(1),
  notes: z.string().optional(),
})
