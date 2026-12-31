import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import axios from 'axios'
import { warehouseApi } from './warehouse-api'
import type { UpdateWarehouseDto, CreateZoneDto, BulkCreateCellsDto } from '@/entities/warehouse/types'
import toast from 'react-hot-toast'

function apiErrorMessage(err: unknown, fallback: string): string {
  if (!axios.isAxiosError(err)) return fallback
  const message = err.response?.data?.message
  if (Array.isArray(message)) return message.join(', ')
  if (typeof message === 'string' && message.length > 0) return message
  return fallback
}

export const warehouseKeys = {
  all: ['warehouses'] as const,
  detail: (id: string) => ['warehouses', id] as const,
  zones: (warehouseId: string) => ['warehouses', warehouseId, 'zones'] as const,
  // Under 'inventory' so every stock event and stock mutation refreshes the map.
  cellMap: (warehouseId: string) => ['inventory', 'cell-map', warehouseId] as const,
  cells: (warehouseId: string, zoneId: string) =>
    ['warehouses', warehouseId, 'zones', zoneId, 'cells'] as const,
}

export function useWarehouses() {
  return useQuery({
    queryKey: warehouseKeys.all,
    queryFn: () => warehouseApi.list(),
    select: (page) => page.items,
  })
}

export function useWarehouse(id: string) {
  return useQuery({
    queryKey: warehouseKeys.detail(id),
    queryFn: () => warehouseApi.get(id),
    enabled: !!id,
  })
}

export function useCreateWarehouse() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: warehouseApi.create,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: warehouseKeys.all })
      toast.success('Склад создан')
    },
    onError: () => toast.error('Ошибка создания склада'),
  })
}

export function useUpdateWarehouse() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (dto: UpdateWarehouseDto & { id: string }) => warehouseApi.update(dto),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: warehouseKeys.all })
      qc.invalidateQueries({ queryKey: warehouseKeys.detail(vars.id) })
      toast.success('Склад обновлён')
    },
    onError: (err) => toast.error(apiErrorMessage(err, 'Ошибка обновления')),
  })
}

export function useZones(warehouseId: string) {
  return useQuery({
    queryKey: warehouseKeys.zones(warehouseId),
    queryFn: () => warehouseApi.listZones(warehouseId),
    enabled: !!warehouseId,
  })
}

export function useCellMap(warehouseId: string) {
  return useQuery({
    queryKey: warehouseKeys.cellMap(warehouseId),
    queryFn: () => warehouseApi.listCellMap(warehouseId),
    enabled: !!warehouseId,
    refetchInterval: 60_000,
  })
}

export function useCreateZone() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (dto: CreateZoneDto & { warehouseId: string }) => warehouseApi.createZone(dto),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: warehouseKeys.zones(vars.warehouseId) })
      toast.success('Зона создана')
    },
    onError: () => toast.error('Ошибка создания зоны'),
  })
}

export function useCells(warehouseId: string, zoneId: string) {
  return useQuery({
    queryKey: warehouseKeys.cells(warehouseId, zoneId),
    queryFn: () => warehouseApi.listCells(warehouseId, zoneId),
    enabled: !!warehouseId && !!zoneId,
  })
}

export function useBulkCreateCells() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (dto: BulkCreateCellsDto & { warehouseId: string }) =>
      warehouseApi.bulkCreateCells(dto),
    onSuccess: (data, vars) => {
      qc.invalidateQueries({ queryKey: warehouseKeys.zones(vars.warehouseId) })
      qc.invalidateQueries({ queryKey: warehouseKeys.cellMap(vars.warehouseId) })
      qc.invalidateQueries({ queryKey: warehouseKeys.cells(vars.warehouseId, vars.zoneId) })
      toast.success(`Создано ${data.created} ячеек`)
    },
    onError: () => toast.error('Ошибка создания ячеек'),
  })
}

export function useUpdateCellLimits() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: warehouseApi.updateCellLimits,
    onSuccess: ({ updated }, vars) => {
      qc.invalidateQueries({ queryKey: warehouseKeys.cells(vars.warehouseId, vars.zoneId) })
      qc.invalidateQueries({ queryKey: warehouseKeys.cellMap(vars.warehouseId) })
      qc.invalidateQueries({ queryKey: ['optimization'] })
      toast.success(`Изменено ячеек: ${updated}`)
    },
    onError: (err) => toast.error(apiErrorMessage(err, 'Не удалось изменить ячейки')),
  })
}
