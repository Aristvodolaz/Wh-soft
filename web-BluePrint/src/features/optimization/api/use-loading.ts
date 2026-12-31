import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import toast from 'react-hot-toast'
import { OrderStatus, OrderType, type Order } from '@/entities/order/types'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { ordersApi } from '@/features/orders/api/orders-api'
import { apiClient } from '@/shared/api'

export interface Axles {
  frontAxleX: number
  rearAxleX: number
  maxFrontAxleKg?: number
  maxRearAxleKg?: number
  tareKg?: number
  tareCogX?: number
}

export interface VehicleData {
  name: string
  plate?: string | null
  length: number
  width: number
  height: number
  maxPayloadKg: number
  axles?: Axles | null
}

export interface Vehicle extends VehicleData {
  id: string
}

export interface LoadStep {
  n: number
  name: string
  sku: string
  order: string
  stop: number
  weightKg: number
  x: number
  y: number
  z: number
  dx: number
  dy: number
  dz: number
  on: number | null
  paint: number
  place: string
}

export interface LoadingScheme {
  vehicle: { name: string; plate: string | null; length: number; width: number; height: number }
  steps: LoadStep[]
  volumePct: number
  payloadPct: number
  weightKg: number
  cog: { x: number; y: number }
  warnings: string[]
}

export interface LoadingResult {
  scheme: LoadingScheme
  unplaced: Array<{ name: string; sku: string; order: string; reason: string }>
  computeMs: number
  taskId: string | null
  /** Why this load must not leave; the server makes no task of it. */
  blockers: string[]
  /** Ways out that the server has calculated: each one works by itself. */
  alternatives: {
    vehicles: Array<{ id: string; name: string; plate: string | null }>
    orders: Array<{ id: string; orderNumber: string }>
  }
}

export interface UnmeasuredProduct {
  productId: string
  sku: string
  name: string
  weight: number | null
}

export interface LoadingRequest {
  vehicleId: string
  orders: Array<{ orderId: string; stop: number }>
  assignedTo?: string
  dryRun?: boolean
  acceptWarnings?: boolean
}

const vehiclesKey = ['vehicles'] as const
const loadableKey = (warehouseId: string) => ['orders', 'loadable', warehouseId] as const
/** The goods are off the shelves, so the vehicle can be loaded. */
const READY = [OrderStatus.PACKED, OrderStatus.IN_PACKING, OrderStatus.PICKED]

function serverError(err: unknown): { message?: string; details?: { products?: UnmeasuredProduct[] } } {
  return (isAxiosError(err) && err.response?.data) || {}
}

/** Products the server refused because it does not know their weight or size. */
export const unmeasuredProducts = (err: unknown): UnmeasuredProduct[] => serverError(err).details?.products ?? []

const showError = (fallback: string) => (err: unknown) => {
  if (!unmeasuredProducts(err).length) toast.error(serverError(err).message ?? fallback)
}

export function useVehicles() {
  return useQuery({
    queryKey: vehiclesKey,
    queryFn: async () => (await apiClient.get<Vehicle[]>('/optimization/vehicles')).data,
  })
}

export function useSaveVehicle() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, data }: { id?: string; data: VehicleData }) =>
      (id
        ? await apiClient.put<Vehicle>(`/optimization/vehicles/${id}`, data)
        : await apiClient.post<Vehicle>('/optimization/vehicles', data)
      ).data,
    onSuccess: () => {
      toast.success('Машина сохранена')
      return qc.invalidateQueries({ queryKey: vehiclesKey })
    },
    onError: showError('Не удалось сохранить машину'),
  })
}

export function useArchiveVehicle() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => apiClient.delete(`/optimization/vehicles/${id}`),
    onSuccess: () => {
      toast.success('Машина убрана из справочника')
      return qc.invalidateQueries({ queryKey: vehiclesKey })
    },
    onError: showError('Не удалось убрать машину'),
  })
}

export function useLoadableOrders(warehouseId: string) {
  return useQuery({
    queryKey: loadableKey(warehouseId),
    queryFn: async () => {
      const found: Order[] = []
      for (const status of READY) {
        let cursor: string | undefined
        do {
          const page = await ordersApi.list({ warehouseId, status, limit: 100, cursor })
          found.push(...page.items)
          cursor = page.nextCursor ?? undefined
        } while (cursor)
      }
      return found.filter((o) => o.type !== OrderType.INBOUND)
    },
    enabled: !!warehouseId,
  })
}

export function useLoadingTask(warehouseId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (request: LoadingRequest) =>
      (await apiClient.post<LoadingResult>(`/optimization/warehouses/${warehouseId}/loading/tasks`, request)).data,
    onSuccess: (result) => {
      if (!result.taskId) return
      toast.success('Задание на погрузку отправлено')
      qc.invalidateQueries({ queryKey: ['tasks'] })
    },
    onError: showError('Не удалось рассчитать погрузку'),
  })
}

export interface ProductMeasure {
  productId: string
  weight: number
  length: number
  width: number
  height: number
}

export function useSaveMeasures() {
  return useMutation({
    mutationFn: async (measures: ProductMeasure[]) => {
      for (const { productId, weight, ...dimensions } of measures) {
        // PATCH replaces all attributes, so the other ones are sent back as they are.
        const { attributes } = await inventoryApi.getProduct(productId)
        await inventoryApi.updateProduct({ id: productId, weight, attributes: { ...attributes, dimensions } })
      }
    },
    onError: showError('Не удалось сохранить габариты'),
  })
}
