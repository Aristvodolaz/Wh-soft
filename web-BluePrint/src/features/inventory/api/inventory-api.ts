import { apiClient } from '@/shared/api'
import type {
  Product,
  CreateProductDto,
  UpdateProductDto,
  InventoryItem,
  ScanResult,
  MoveInventoryDto,
  MovementResponse,
} from '@/entities/inventory/types'

export const inventoryApi = {
  // Products
  listProducts: async (params?: { search?: string; cursor?: string; limit?: number }): Promise<{ items: Product[]; nextCursor: string | null }> => {
    const { data } = await apiClient.get<{ items: Product[]; nextCursor: string | null }>('/inventory/products', { params })
    return data
  },

  getProduct: async (id: string): Promise<Product> => {
    const { data } = await apiClient.get<Product>(`/inventory/products/${id}`)
    return data
  },

  createProduct: async (dto: CreateProductDto): Promise<Product> => {
    const { data } = await apiClient.post<Product>('/inventory/products', dto)
    return data
  },

  updateProduct: async ({ id, ...dto }: UpdateProductDto & { id: string }): Promise<Product> => {
    const { data } = await apiClient.patch<Product>(`/inventory/products/${id}`, dto)
    return data
  },

  // Inventory items
  listInventory: async (
    warehouseId: string,
    params?: { search?: string; cursor?: string; limit?: number },
  ): Promise<{ items: InventoryItem[]; nextCursor: string | null }> => {
    const { data } = await apiClient.get<{ items: InventoryItem[]; nextCursor: string | null }>('/inventory', {
      params: { warehouseId, ...params },
    })
    return data
  },

  scan: async (barcode: string, warehouseId: string): Promise<ScanResult> => {
    const { data } = await apiClient.get<ScanResult>('/inventory/scan', {
      params: { barcode, warehouseId },
    })
    return data
  },

  move: async (dto: MoveInventoryDto): Promise<MovementResponse> => {
    const { data } = await apiClient.post<MovementResponse>('/inventory/move', dto)
    return data
  },

  adjust: async (dto: {
    inventoryItemId: string
    warehouseId: string
    expectedQuantity: number
    actualQuantity?: number
    delta?: number
    reason: string
  }): Promise<{ before: number; after: number }> => {
    const { data } = await apiClient.post<{ before: number; after: number }>('/inventory/adjust', dto)
    return data
  },

  listMovements: async (
    warehouseId: string,
    params?: { inventoryItemId?: string; limit?: number; cursor?: string },
  ): Promise<{ items: MovementResponse[]; nextCursor: string | null }> => {
    const { data } = await apiClient.get<{ items: MovementResponse[]; nextCursor: string | null }>(
      '/inventory/movements',
      { params: { warehouseId, ...params } },
    )
    return data
  },
}
