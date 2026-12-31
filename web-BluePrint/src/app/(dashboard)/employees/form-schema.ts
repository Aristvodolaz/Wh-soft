import { z } from 'zod'
import { Role } from '@/entities/auth/types'

export const employeeSchema = z.object({
  firstName: z.string().min(1, 'Обязательное поле'),
  lastName: z.string().min(1, 'Обязательное поле'),
  email: z.string().email('Введите email'),
  role: z.nativeEnum(Role),
  pin: z.string().regex(/^(\d{4,6})?$/, 'От 4 до 6 цифр').optional(),
  isActive: z.boolean().default(true),
  password: z.string().optional(),
})
