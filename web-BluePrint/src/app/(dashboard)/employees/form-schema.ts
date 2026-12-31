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

const cell = z.string().trim().default('')

/** A row of the CSV file. An empty role is a worker, the narrowest one that uses the terminal. */
export const importSchema = z.object({
  email: cell.pipe(z.string().email('Введите email')),
  password: z.string().default('').pipe(z.string().min(8, 'Не короче 8 символов')),
  firstName: cell.pipe(z.string().min(1, 'Обязательное поле')),
  lastName: cell.pipe(z.string().min(1, 'Обязательное поле')),
  role: cell.transform((role) => role.toUpperCase() || Role.WORKER)
    .pipe(z.nativeEnum(Role, { error: `Одно из: ${Object.values(Role).join(', ')}` })),
  pin: cell.pipe(z.string().regex(/^(\d{4,6})?$/, 'От 4 до 6 цифр')).transform((pin) => pin || undefined),
})
