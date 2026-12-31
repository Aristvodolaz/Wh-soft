import { z } from 'zod'
import { TaskType, TaskPriority } from '@/entities/task/types'

export const createSchema = z.object({
  warehouseId: z.string().min(1),
  type: z.nativeEnum(TaskType),
  title: z.string().min(1, 'Обязательное поле'),
  priority: z.nativeEnum(TaskPriority).default(TaskPriority.NORMAL),
  description: z.string().optional(),
  dueAt: z.string().optional(),
})
