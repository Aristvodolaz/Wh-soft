import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { tasksApi } from './tasks-api'
import type {
  AssignTaskDto,
  CompleteTaskDto,
  TaskType,
} from '@/entities/task/types'
import toast from 'react-hot-toast'
import { errorMessage } from '@/features/micro/lib/format'
import { announceOnce } from '@/shared/lib/announce-once'
import { allPages } from '@/shared/lib/all-pages'

export const taskKeys = {
  all: ['tasks'] as const,
  list: (params?: object) => ['tasks', 'list', params] as const,
  my: ['tasks', 'my'] as const,
  overdue: (warehouseId?: string) => ['tasks', 'overdue', warehouseId] as const,
  detail: (id: string) => ['tasks', id] as const,
}

export type TaskFilters = Omit<NonNullable<Parameters<typeof tasksApi.list>[0]>, 'search' | 'cursor' | 'limit'>

export function useTasks(params?: TaskFilters, enabled = true) {
  return useQuery({
    enabled,
    queryKey: taskKeys.list(params),
    queryFn: () => allPages((page) => tasksApi.list({ ...params, ...page })),
    select: (page) => page.items,
  })
}

export function useMyTasks() {
  return useQuery({
    queryKey: taskKeys.my,
    queryFn: () => allPages((page) => tasksApi.myTasks(page)),
    select: (page) => page.items,
  })
}

export function useOverdueTasks(warehouseId?: string) {
  return useQuery({
    queryKey: taskKeys.overdue(warehouseId),
    queryFn: () => allPages((page) => tasksApi.overdue(warehouseId, page)),
    select: (page) => page.items,
  })
}

export function useTask(id: string) {
  return useQuery({
    queryKey: taskKeys.detail(id),
    queryFn: () => tasksApi.get(id),
    enabled: !!id,
  })
}

export function useCreateTask() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: tasksApi.create,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: taskKeys.all })
      toast.success('Задача создана')
    },
    onError: (error) => toast.error(errorMessage(error)),
  })
}

export function useAssignTask() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (dto: AssignTaskDto & { taskId: string }) => tasksApi.assign(dto),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: taskKeys.all })
      qc.invalidateQueries({ queryKey: taskKeys.detail(vars.taskId) })
      toast.success('Задача назначена')
    },
    onError: (error) => toast.error(errorMessage(error)),
  })
}

export function useTaskTransition() {
  const qc = useQueryClient()

  const invalidate = (id: string) => {
    qc.invalidateQueries({ queryKey: taskKeys.all })
    qc.invalidateQueries({ queryKey: taskKeys.detail(id) })
  }

  const start = useMutation({
    mutationFn: tasksApi.start,
    onSuccess: (_, id) => { invalidate(id); toast.success('Задача начата') },
    onError: (error) => toast.error(errorMessage(error)),
  })

  const complete = useMutation({
    mutationFn: (dto: CompleteTaskDto & { id: string }) => tasksApi.complete(dto),
    onSuccess: (data) => {
      invalidate(data.id)
      if (announceOnce(`task.completed:${data.id}`)) toast.success('Задача выполнена')
    },
    onError: (error) => toast.error(errorMessage(error)),
  })

  const fail = useMutation({
    mutationFn: (dto: CompleteTaskDto & { id: string }) => tasksApi.fail(dto),
    onSuccess: (data) => { invalidate(data.id); toast('Задача помечена как невыполненная') },
    onError: (error) => toast.error(errorMessage(error)),
  })

  const cancel = useMutation({
    mutationFn: tasksApi.cancel,
    onSuccess: (_, id) => { invalidate(id); toast.success('Задача отменена') },
    onError: (error) => toast.error(errorMessage(error)),
  })

  return { start, complete, fail, cancel }
}

export function useAutoAssign() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ warehouseId, type }: { warehouseId: string; type?: TaskType }) =>
      tasksApi.autoAssign(warehouseId, type),
    onSuccess: (task) => {
      qc.invalidateQueries({ queryKey: taskKeys.all })
      toast.success(`Задача назначена: ${task.title}`)
    },
    onError: (error) => toast.error(errorMessage(error)),
  })
}

export function useClaimTask() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (taskId: string) => tasksApi.claim(taskId),
    onSuccess: (task) => {
      qc.invalidateQueries({ queryKey: taskKeys.all })
      qc.invalidateQueries({ queryKey: taskKeys.detail(task.id) })
      toast.success(`Задача забронирована: ${task.title}`)
    },
    onError: (error) => toast.error(errorMessage(error)),
  })
}
