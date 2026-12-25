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

export interface MovementFilters {
  inventoryItemId?: string
  type?: string
  productId?: string
  performedBy?: string
  zoneId?: string
  /** Local days, YYYY-MM-DD, in `timezone`; the end day is not included. */
  start?: string
  end_exclusive?: string
  timezone?: string
  limit?: number
  cursor?: string
}

/** A row of the movement list: the server adds the names that ids stand for. */
export interface MovementRow extends MovementResponse {
  sku?: string | null
  productName?: string | null
  fromCellCode?: string | null
  toCellCode?: string | null
  performerName?: string | null
  lotNumber?: string | null
  serialNumber?: string | null
  expiryDate?: string | null
}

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

  scan: async (barcode: string, warehouseId: string): Promise<ScanResult & { cellId?: string }> => {
    const { data } = await apiClient.get<ScanResult & { cellId?: string }>('/inventory/scan', {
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
    params?: MovementFilters,
  ): Promise<{ items: MovementRow[]; nextCursor: string | null }> => {
    const { data } = await apiClient.get<{ items: MovementRow[]; nextCursor: string | null }>(
      '/inventory/movements',
      { params: { warehouseId, ...params } },
    )
    return data
  },
}
