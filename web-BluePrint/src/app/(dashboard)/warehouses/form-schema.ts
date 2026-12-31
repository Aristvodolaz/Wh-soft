import { z } from 'zod'

export const warehouseSchema = z.object({
  name: z.string().min(1, 'Обязательное поле'),
  code: z.string().min(1, 'Обязательное поле').regex(/^[A-Z0-9_-]+$/, 'Только заглавные буквы, цифры, - и _'),
  address: z.string().optional(),
  city: z.string().optional(),
  country: z.string().optional(),
  timezone: z.string().default('UTC'),
  isActive: z.boolean().optional(),
})
