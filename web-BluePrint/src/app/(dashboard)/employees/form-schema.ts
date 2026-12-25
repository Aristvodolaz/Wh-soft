import { z } from 'zod'
import { Role } from '@/entities/auth/types'

export const employeeSchema = z.object({
  id: z.string().uuid('Введите корректный UUID'),
  firstName: z.string().min(1, 'Обязательное поле'),
  lastName: z.string().min(1, 'Обязательное поле'),
  email: z.string().email('Введите email'),
  role: z.nativeEnum(Role),
  phone: z.string().optional(),
  hiredAt: z.string().optional(),
  notes: z.string().optional(),
  isActive: z.boolean().default(true),
  password: z.string().optional(),
})
