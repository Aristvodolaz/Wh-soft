import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import toast from 'react-hot-toast'
import type { TaskType } from '@/entities/task/types'
import { apiClient } from '@/shared/api'

export type LoadAlert = 'OVERLOAD' | 'UNDERLOAD' | 'IDLE'

export interface Performance {
  completed: number
  failed: number
  factMinutes: number
  normMinutes: number
  speedPct: number | null
  qualityPct: number | null
}

export interface EmployeeLive {
  userId: string
  name: string
  shiftStart: string | null
  shiftEnd: string | null
  current: { title: string; type: TaskType; minutes: number; normMinutes: number } | null
  queue: number
  loadPct: number | null
  idleMinutes: number | null
  alerts: LoadAlert[]
  shift: Performance
}

export interface PlannedShift {
  id: string
  userId: string
  startsAt: string
  endsAt: string
}

export interface WorkforceLive {
  generatedAt: string
  employees: EmployeeLive[]
  staff: Array<{ userId: string; name: string }>
  shifts: PlannedShift[]
  unassignedTasks: number
  offShiftTasks: number
  rating: Array<Performance & { userId: string; name: string }>
}

export interface NewShift {
  userId: string
  startsAt: string
  endsAt: string
}

// Under ['tasks'], so the task events of the WebSocket refresh the panel at once.
const liveKey = (warehouseId: string) => ['tasks', 'workload', warehouseId] as const

export function useWorkload(warehouseId: string, idleMinutes: number) {
  return useQuery({
    queryKey: [...liveKey(warehouseId), idleMinutes],
    queryFn: async () =>
      (await apiClient.get<WorkforceLive>(`/optimization/warehouses/${warehouseId}/workforce/live`, {
        params: { idleMinutes },
      })).data,
    enabled: !!warehouseId,
    refetchInterval: 30_000, // idle time grows without any event
  })
}

export function useAddShift(warehouseId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ userId, ...times }: NewShift) =>
      apiClient.post(`/employees/${userId}/shifts`, { ...times, warehouseId }),
    onSuccess: () => {
      toast.success('Смена назначена')
      qc.invalidateQueries({ queryKey: liveKey(warehouseId) })
    },
    onError: (err) =>
      toast.error(
        isAxiosError(err) && err.response?.status === 403
          ? 'Нет прав назначать смену этому сотруднику'
          : 'Не удалось назначить смену',
      ),
  })
}

export function useCancelShift(warehouseId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (shift: PlannedShift) =>
      apiClient.delete(`/employees/${shift.userId}/warehouses/${warehouseId}/shifts/${shift.id}`),
    onSuccess: () => toast.success('Готово'),
    onError: (err) =>
      toast.error(
        isAxiosError(err) && err.response?.status === 404 ? 'Смена уже закончилась' : 'Не удалось изменить смену',
      ),
    onSettled: () => qc.invalidateQueries({ queryKey: liveKey(warehouseId) }),
  })
}

export function useWarehouseStaff(warehouseId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ userId, attach }: { userId: string; attach: boolean }) => {
      const url = `/employees/${userId}/warehouses/${warehouseId}`
      return attach ? apiClient.put(url) : apiClient.delete(url)
    },
    onSuccess: (_, { attach }) => {
      toast.success(attach ? 'Сотрудник привязан к складу' : 'Сотрудник отвязан от склада')
      return qc.invalidateQueries({ queryKey: liveKey(warehouseId) })
    },
    onError: (err) => {
      const status = isAxiosError(err) ? err.response?.status : undefined
      toast.error(
        status === 409
          ? 'Сначала закройте задачи и смены сотрудника на этом складе'
          : status === 403
            ? 'Нет прав управлять этим сотрудником'
            : 'Не удалось изменить привязку',
      )
    },
  })
}
