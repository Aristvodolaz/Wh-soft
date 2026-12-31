import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import toast from 'react-hot-toast'
import type { TaskPriority, TaskType } from '@/entities/task/types'
import type { Role } from '@/entities/auth/types'
import { apiClient } from '@/shared/api'

export type LoadAlert = 'OVERLOAD' | 'UNDERLOAD' | 'IDLE'

export interface Performance {
  completed: number
  failed: number
  timed: number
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
  queuedMinutes: number
  capacityMinutes: number | null
  loadPct: number | null
  idleMinutes: number | null
  alerts: LoadAlert[]
  shift: Performance
}

/** What to know about a person before giving them a task. */
export interface StaffLoad {
  userId: string
  name: string
  role: Role
  /** End of the running shift; null off shift. */
  shiftEnd: string | null
  tasks: number
  queuedMinutes: number
  capacityMinutes: number | null
  loadPct: number | null
  coefficient: number
  /** Task types this person may finish. */
  allowedTypes: TaskType[]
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
  staff: StaffLoad[]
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

export interface DistributionTask {
  id: string
  title: string
  type: TaskType
  priority: TaskPriority
  dueAt: string | null
  normMinutes: number
  userId: string | null
  reason: 'NO_RIGHT' | 'NO_TIME' | null
}

export interface DistributionProposal {
  generatedAt: string
  employees: StaffLoad[]
  tasks: DistributionTask[]
  freeTasks: number
}

export interface TypeForecast {
  tasks: number
  expectedTasks: number
  normMinutes: number
  minutes: number
  uncoveredMinutes: number
}

export interface DayForecast {
  day: string
  tasks: number
  expectedTasks: number | null
  normMinutes: number
  projectedMinutes: number
  capacityMinutes: number
  loadPct: number
  fteNeeded: number
  fteAvailable: number
  fteShortage: number
  fteSurplus: number
  status: 'OK' | 'HIGH' | 'OVERLOAD'
  byType: Partial<Record<TaskType, TypeForecast>>
  employees: Array<{
    userId: string
    name: string
    coefficient: number
    assignedTasks: number
    projectedMinutes: number
    capacityMinutes: number
    plan: Array<{ type: TaskType; minutes: number }>
  }>
}

export interface WorkloadForecast {
  generatedAt: string
  historyWeeks: number
  days: DayForecast[]
}

export interface CardResult extends Performance {
  avgMinutes: number | null
  avgNormMinutes: number | null
}

export interface EmployeeCard {
  name: string
  role: Role
  isActive: boolean
  timeZone: string
  access: Array<{ id: string; name: string }> | null
  attached: Array<{ id: string; name: string }>
  minTimedTasks: number
  days: number
  total: CardResult
  rejectedOperations: number | null
  coefficient: { value: number; shiftsUsed: number; tasksUsed: number } | null
  byType: Array<CardResult & { type: TaskType }>
  weeks: Array<CardResult & { week: string }>
  currentShift: (CardResult & { id: string; startsAt: string; endsAt: string }) | null
  nextShift: { id: string; startsAt: string; endsAt: string } | null
  shifts: Array<CardResult & { id: string; startsAt: string; endsAt: string }>
}

const workforceUrl = (warehouseId: string) => `/optimization/warehouses/${warehouseId}/workforce`

export function useWorkloadForecast(warehouseId: string) {
  return useQuery({
    queryKey: ['tasks', 'forecast', warehouseId],
    queryFn: async () => (await apiClient.get<WorkloadForecast>(`${workforceUrl(warehouseId)}/forecast`)).data,
    enabled: !!warehouseId,
  })
}

export function useEmployeeCard(warehouseId: string, userId: string, days: number) {
  return useQuery({
    queryKey: ['tasks', 'card', warehouseId, userId, days],
    queryFn: async () =>
      (await apiClient.get<EmployeeCard>(`${workforceUrl(warehouseId)}/employees/${userId}`, { params: { days } })).data,
    enabled: !!warehouseId,
  })
}

/** Not under ['tasks']: a live refresh would wipe the corrections the manager is making. */
export function useDistribution(warehouseId: string) {
  return useQuery({
    queryKey: ['distribution', warehouseId],
    queryFn: async () => (await apiClient.get<DistributionProposal>(`${workforceUrl(warehouseId)}/distribution`)).data,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

export function useApplyDistribution(warehouseId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (assignments: Array<{ userId: string; taskIds: string[] }>) =>
      (await apiClient.post<{ assigned: number; skipped: string[] }>(`${workforceUrl(warehouseId)}/distribution`, {
        assignments,
      })).data,
    onSuccess: ({ assigned, skipped }) => {
      const text = `Назначено заданий: ${assigned}`
      if (skipped.length) toast(`${text}. Уже заняты или закрыты: ${skipped.length}`)
      else toast.success(text)
    },
    onError: (err) => {
      const message = isAxiosError(err) ? err.response?.data?.message : undefined
      toast.error(typeof message === 'string' ? message : 'Не удалось назначить задания')
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['tasks'] }),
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
    onError: (err) => {
      const { status, data } = (isAxiosError(err) && err.response) || {}
      toast.error(
        status === 403
          ? 'Нет прав назначать смену этому сотруднику'
          : status === 409 && typeof data?.message === 'string'
            ? data.message // the shift it overlaps
            : 'Не удалось назначить смену',
      )
    },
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
