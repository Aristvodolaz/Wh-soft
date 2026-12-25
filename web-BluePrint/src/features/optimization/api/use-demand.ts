import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import toast from 'react-hot-toast'
import { apiClient } from '@/shared/api'

export interface DemandHistorySummary {
  rows: number
  products: number
  from: string | null
  to: string | null
}

export interface DemandImportReport extends DemandHistorySummary {
  saved: boolean
  errorCount: number
  errors: Array<{ line: number; message: string }>
  outlierCount: number
  outliers: Array<{ sku: string; day: string; quantity: number; replacedBy: number }>
  gapDays: string[]
}

export interface ForecastItem {
  productId: string
  sku: string
  name: string
  availableQty: number
  /** Free stock in the cell goods are picked from; the forecast is for it. */
  pickQty: number
  /** Free stock in other storage cells: a refill can be taken only from there. */
  reserveQty: number
  avgDailyDemand: number
  hoursToZeroConservative: number | null
  needsReplenishment: boolean
  recommendedQty: number
  openReplenishTask: boolean
}

const historyKey = (warehouseId: string) => ['optimization', 'demand-history', warehouseId] as const
const forecastKey = (warehouseId: string) => ['optimization', 'forecast', warehouseId] as const
const url = (warehouseId: string, path: string) => `/optimization/warehouses/${warehouseId}/${path}`
// A 90-day file can hold hundreds of thousands of lines, so the default 15 s is not enough.
const LONG = 120_000

export function useDemandHistory(warehouseId: string) {
  return useQuery({
    queryKey: historyKey(warehouseId),
    queryFn: async () => (await apiClient.get<DemandHistorySummary>(url(warehouseId, 'demand-history'))).data,
    enabled: !!warehouseId,
  })
}

export function useReplenishmentForecast(warehouseId: string) {
  return useQuery({
    queryKey: forecastKey(warehouseId),
    queryFn: async () =>
      (await apiClient.get<{ items: ForecastItem[] }>(url(warehouseId, 'replenishment/forecast'), { timeout: LONG })).data.items,
    enabled: !!warehouseId,
    staleTime: 5 * 60_000, // seconds of server CPU on a large warehouse
  })
}

/** `dryRun` only checks the file; nothing is stored until the user confirms the report. */
export function useImportDemand(warehouseId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ file, dryRun }: { file: File; dryRun: boolean }) => {
      const form = new FormData()
      form.append('file', file)
      const { data } = await apiClient.post<DemandImportReport>(url(warehouseId, 'demand-history'), form, {
        params: { dryRun },
        headers: { 'Content-Type': 'multipart/form-data' },
        timeout: LONG,
      })
      return data
    },
    onSuccess: (report) => {
      if (!report.saved) return
      toast.success(`История загружена, записей: ${report.rows}`)
      qc.invalidateQueries({ queryKey: historyKey(warehouseId) })
      qc.invalidateQueries({ queryKey: forecastKey(warehouseId) })
    },
    onError: (err) => {
      const status = isAxiosError(err) ? err.response?.status : undefined
      const message = isAxiosError(err) ? err.response?.data?.message : undefined
      if (status === 413) toast.error('Файл больше 20 МБ. Разделите его на части')
      else toast.error(status === 422 && typeof message === 'string' ? message : 'Не удалось обработать файл')
    },
  })
}

export function useClearDemand(warehouseId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: () => apiClient.delete(url(warehouseId, 'demand-history')),
    onSuccess: () => {
      toast.success('Загруженная история удалена')
      qc.invalidateQueries({ queryKey: historyKey(warehouseId) })
      qc.invalidateQueries({ queryKey: forecastKey(warehouseId) })
    },
    onError: () => toast.error('Не удалось удалить историю'),
  })
}

export function useCreateReplenishment(warehouseId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async () =>
      (await apiClient.post<{ created: number }>(url(warehouseId, 'replenishment/tasks'), undefined, { timeout: LONG })).data,
    onSuccess: ({ created }) => {
      toast.success(`Создано заданий: ${created}`)
      qc.invalidateQueries({ queryKey: ['tasks'] })
      qc.invalidateQueries({ queryKey: forecastKey(warehouseId) })
    },
    onError: () => toast.error('Не удалось создать задания'),
  })
}
