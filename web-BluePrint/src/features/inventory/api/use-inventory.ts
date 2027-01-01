import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { inventoryApi, type MovementFilters } from './inventory-api'
import type { UpdateProductDto, MoveInventoryDto } from '@/entities/inventory/types'
import { errorMessage } from '@/features/micro/lib/format'
import { allPages } from '@/shared/lib/all-pages'
import toast from 'react-hot-toast'

export const inventoryKeys = {
  products: ['products'] as const,
  product: (id: string) => ['products', id] as const,
  inventory: (warehouseId: string) => ['inventory', warehouseId] as const,
  scan: (barcode: string, warehouseId: string) => ['scan', barcode, warehouseId] as const,
  movements: (warehouseId: string) => ['movements', warehouseId] as const,
}

export function useProducts(enabled = true) {
  return useQuery({
    enabled,
    queryKey: inventoryKeys.products,
    queryFn: () => allPages(inventoryApi.listProducts),
    select: (page) => page.items,
  })
}

/** The server searches the whole catalogue; an exact SKU or barcode comes first. */
export function useProductSearch(search: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: [...inventoryKeys.products, 'search', search],
    queryFn: () => inventoryApi.listProducts({ search: search || undefined, limit: 20 }),
  })
}

export function useProduct(id: string) {
  return useQuery({
    queryKey: inventoryKeys.product(id),
    queryFn: () => inventoryApi.getProduct(id),
    enabled: !!id,
  })
}

export function useCreateProduct() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: inventoryApi.createProduct,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: inventoryKeys.products })
      toast.success('Товар создан')
    },
    onError: (error) => toast.error(errorMessage(error)),
  })
}

export function useUpdateProduct() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (dto: UpdateProductDto & { id: string }) => inventoryApi.updateProduct(dto),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: inventoryKeys.products })
      qc.invalidateQueries({ queryKey: inventoryKeys.product(vars.id!) })
      toast.success('Товар обновлён')
    },
    onError: (error) => toast.error(errorMessage(error)),
  })
}

interface ProductSizeInput {
  id: string
  weight: number
  dimensions: { length: number; width: number; height: number }
  thisSideUp: boolean
}

export function useSaveProductSize() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, weight, dimensions, thisSideUp }: ProductSizeInput) => {
      // PATCH replaces all attributes, so the other ones are sent back as they are.
      const { attributes } = await inventoryApi.getProduct(id)
      return inventoryApi.updateProduct({ id, weight, attributes: { ...attributes, dimensions, thisSideUp } })
    },
    onSuccess: (_, { id }) => {
      qc.invalidateQueries({ queryKey: inventoryKeys.products })
      qc.invalidateQueries({ queryKey: inventoryKeys.product(id) })
      qc.invalidateQueries({ queryKey: ['optimization'] })
      toast.success('Размер сохранён')
    },
    onError: () => toast.error('Не удалось сохранить размер'),
  })
}

export function useInventory(warehouseId: string) {
  return useQuery({
    queryKey: inventoryKeys.inventory(warehouseId),
    queryFn: () => allPages((page) => inventoryApi.listInventory(warehouseId, page)),
    select: (page) => page.items,
    enabled: !!warehouseId,
  })
}

export function useMoveInventory() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (dto: MoveInventoryDto) => inventoryApi.move(dto),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: inventoryKeys.inventory(vars.warehouseId) })
      qc.invalidateQueries({ queryKey: inventoryKeys.movements(vars.warehouseId) })
      toast.success('Товар перемещён')
    },
    onError: (error, vars) => {
      toast.error(errorMessage(error))
      // A refusal means that the stock on the screen is old. After a lost answer it stays, so that the same command can be repeated.
      const status = (error as { response?: { status?: number } }).response?.status
      if (status && status < 500) qc.invalidateQueries({ queryKey: inventoryKeys.inventory(vars.warehouseId) })
    },
  })
}

export function useScanBarcode(barcode: string, warehouseId: string) {
  return useQuery({
    queryKey: inventoryKeys.scan(barcode, warehouseId),
    queryFn: () => inventoryApi.scan(barcode, warehouseId),
    enabled: !!barcode && !!warehouseId,
  })
}

/** The whole history under the filters, loaded page by page. */
export function useMovementPages(warehouseId: string, filters: MovementFilters) {
  return useInfiniteQuery({
    queryKey: [...inventoryKeys.movements(warehouseId), 'pages', filters],
    queryFn: ({ pageParam }) => inventoryApi.listMovements(warehouseId, { ...filters, limit: 50, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: !!warehouseId,
  })
}

export function useMovements(
  warehouseId: string,
  params?: { inventoryItemId?: string; limit?: number; cursor?: string },
) {
  return useQuery({
    queryKey: [...inventoryKeys.movements(warehouseId), params],
    queryFn: () => inventoryApi.listMovements(warehouseId, params),
    enabled: !!warehouseId,
  })
}
