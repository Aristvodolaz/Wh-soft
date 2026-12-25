import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/shared/api'
import { inventoryKeys } from './use-inventory'

export type StockCountStatus = 'OPEN' | 'CLOSED' | 'CANCELLED'

export interface StockCount {
  id: string
  warehouseId: string
  zoneId: string | null
  zoneCode: string | null
  status: StockCountStatus
  createdAt: string
  createdBy: string | null
  closedAt: string | null
  closedBy: string | null
  lines: number
  counted: number
  discrepancies: number
}

export interface StockCountLine {
  id: string
  inventoryItemId: string
  sku: string
  productName: string
  cellCode: string | null
  lotNumber: string | null
  serialNumber: string | null
  expiryDate: string | null
  expectedQuantity: number
  currentQuantity: number
  countedQuantity: number | null
  countedAt: string | null
}

export interface StockCountDetails extends StockCount {
  items: StockCountLine[]
}

const URL = '/inventory/counts'
const keys = {
  list: (warehouseId: string) => ['stock-counts', warehouseId] as const,
  one: (warehouseId: string, id: string) => ['stock-counts', warehouseId, id] as const,
}

export function useStockCounts(warehouseId: string) {
  return useQuery({
    queryKey: keys.list(warehouseId),
    queryFn: async () => (await apiClient.get<StockCount[]>(URL, { params: { warehouseId } })).data,
    enabled: !!warehouseId,
  })
}

export function useStockCount(warehouseId: string, id: string | null) {
  return useQuery({
    queryKey: keys.one(warehouseId, id ?? ''),
    queryFn: async () => (await apiClient.get<StockCountDetails>(`${URL}/${id}`, { params: { warehouseId } })).data,
    enabled: !!warehouseId && !!id,
  })
}

type Command =
  | { action: 'create'; commandId: string; zoneId?: string }
  | { action: 'entries'; id: string; entries: Array<{ lineId: string; countedQuantity: number; expectedQuantity: number }> }
  | { action: 'close' | 'cancel'; id: string }

export function useStockCountCommand(warehouseId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (command: Command) => {
      const url = command.action === 'create' ? URL : `${URL}/${command.id}/${command.action}`
      const body =
        command.action === 'create'
          ? { warehouseId, commandId: command.commandId, zoneId: command.zoneId }
          : command.action === 'entries'
            ? { warehouseId, entries: command.entries }
            : { warehouseId }
      return (await apiClient.post<StockCountDetails>(url, body)).data
    },
    // Also after a refusal: the usual reason is that the stock has moved, and the new number must be shown.
    onSettled: () => {
      qc.invalidateQueries({ queryKey: keys.list(warehouseId) })
      qc.invalidateQueries({ queryKey: inventoryKeys.inventory(warehouseId) })
      qc.invalidateQueries({ queryKey: inventoryKeys.movements(warehouseId) })
    },
  })
}
