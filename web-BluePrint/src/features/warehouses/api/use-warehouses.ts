import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { warehouseApi } from './warehouse-api'
import type { UpdateWarehouseDto, CreateZoneDto, BulkCreateCellsDto } from '@/entities/warehouse/types'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { errorMessage } from '@/features/micro/lib/format'
import { allPages } from '@/shared/lib/all-pages'
import toast from 'react-hot-toast'

export const warehouseKeys = {
  all: ['warehouses'] as const,
  detail: (id: string) => ['warehouses', id] as const,
  zones: (warehouseId: string) => ['warehouses', warehouseId, 'zones'] as const,
  // Under 'inventory' so every stock event and stock mutation refreshes the map.
  cellMap: (warehouseId: string) => ['inventory', 'cell-map', warehouseId] as const,
  cells: (warehouseId: string, zoneId: string) =>
    ['warehouses', warehouseId, 'zones', zoneId, 'cells'] as const,
}

export function useWarehouses(enabled = true) {
  return useQuery({
    enabled,
    queryKey: warehouseKeys.all,
    queryFn: async () => {
      const page = await allPages(warehouseApi.list)
      // The remembered warehouse may be closed or no longer allowed: the field showed the first one of the list
      // while the page asked for the remembered one and looked empty.
      const { selectedWarehouseId, setWarehouse } = useAuthStore.getState()
      if (page.items.length && !page.items.some((w) => w.id === selectedWarehouseId)) setWarehouse(page.items[0].id)
      return page
    },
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
    onError: (error) => toast.error(errorMessage(error)),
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
    onError: (error) => toast.error(errorMessage(error)),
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
    onError: (error) => toast.error(errorMessage(error)),
  })
}

export function useUpdateZone() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: warehouseApi.updateZone,
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: warehouseKeys.zones(vars.warehouseId) })
      // Slotting and replenishment choose cells by the zone type.
      qc.invalidateQueries({ queryKey: ['optimization'] })
      toast.success('Зона изменена')
    },
    onError: (error) => toast.error(errorMessage(error)),
  })
}

export function useDeleteZone() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: warehouseApi.deleteZone,
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: warehouseKeys.zones(vars.warehouseId) })
      qc.invalidateQueries({ queryKey: warehouseKeys.cellMap(vars.warehouseId) })
      toast.success('Зона удалена')
    },
    onError: (error) => toast.error(errorMessage(error)),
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
      toast.success(`Создано ячеек: ${data.created}`)
    },
    onError: (error) => toast.error(errorMessage(error)),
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
    onError: (err) => toast.error(errorMessage(err)),
  })
}
