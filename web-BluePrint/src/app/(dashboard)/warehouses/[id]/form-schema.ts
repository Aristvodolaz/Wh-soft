import { z } from 'zod'

export const bulkCellsSchema = z.object({
  template: z.string().min(1, 'Обязательное поле').default('A-{row}-{rack}-{shelf}'),
  rows: z.coerce.number().min(1).max(100),
  racks: z.coerce.number().min(1).max(100),
  shelves: z.coerce.number().min(1).max(50),
})
