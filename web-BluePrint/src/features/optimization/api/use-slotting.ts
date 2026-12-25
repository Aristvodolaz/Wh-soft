import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import toast from 'react-hot-toast'
import { apiClient } from '@/shared/api'

export interface SlottingMove {
  productId: string
  sku: string
  abc: 'A' | 'B' | 'C'
  xyz: 'X' | 'Y' | 'Z'
  fromCode: string
  toCode: string
  savedTravelM: number
  quantity: number
  openTask: boolean
  /** Part of a confirmed plan, waits until its cell is free. */
  queued: boolean
  /** Buffer cell of a swap. */
  viaCode: string | null
  /** Why confirming the plan leaves this move out. */
  manualReason: string | null
  warnings: Array<{ code: string; message: string }>
}

export interface SlottingPlan {
  planId: string
  /** Moves that become tasks when this planId is confirmed. */
  applicable: number
  baselineTravelM: number
  proposedTravelM: number
  savedTravelM: number
  reductionPct: number
  moves: SlottingMove[]
  classified: Array<{ abc: 'A' | 'B' | 'C'; picks: number }>
  blocked: Array<{ productId: string }>
  skippedSkus: Array<{ productId: string; sku: string; reason: string }>
  stopped?: 'size' | 'cpu' | 'time' | null
}

// Not under 'inventory': the plan is costly to compute, so stock events must not recompute it.
const planKey = (warehouseId: string) => ['optimization', 'slotting', warehouseId] as const
const url = (warehouseId: string, action: string) => `/optimization/warehouses/${warehouseId}/slotting/${action}`

export function useSlottingPlan(warehouseId: string) {
  return useQuery({
    queryKey: planKey(warehouseId),
    queryFn: async () => (await apiClient.get<SlottingPlan>(url(warehouseId, 'plan'))).data,
    enabled: !!warehouseId,
  })
}

/** Confirms the plan the user saw. The server refuses with 409 when stock or demand has changed since. */
export function useApplySlotting(warehouseId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (planId: string) =>
      (await apiClient.post<{ created: number }>(url(warehouseId, 'apply'), { planId })).data,
    onSuccess: ({ created }) => {
      qc.invalidateQueries({ queryKey: ['tasks'] })
      if (created > 0) toast.success(`Создано заданий: ${created}`)
      else toast('Новых заданий нет: этот план уже выполняется')
    },
    onError: (err) =>
      toast.error(
        isAxiosError(err) && err.response?.status === 409
          ? 'Остатки изменились, план пересчитан. Проверьте его ещё раз'
          : 'Не удалось создать задания',
      ),
    onSettled: () => qc.invalidateQueries({ queryKey: planKey(warehouseId) }),
  })
}
