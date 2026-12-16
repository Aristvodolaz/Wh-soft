import { apiClient } from '@/shared/api'
import type {
  Order,
  OrderItem,
  CreateOrderDto,
  UpdateOrderDto,
  AddOrderItemDto,
  OrderType,
  OrderStatus,
} from '@/entities/order/types'

export const ordersApi = {
  list: async (params?: {
    warehouseId?: string
    type?: OrderType
    status?: OrderStatus
    search?: string
    cursor?: string
    limit?: number
  }): Promise<{ items: Order[]; nextCursor: string | null }> => {
    const { data } = await apiClient.get<{ items: Order[]; nextCursor: string | null }>('/orders', { params })
    return data
  },

  get: async (id: string): Promise<Order> => {
    const { data } = await apiClient.get<Order>(`/orders/${id}`)
    return data
  },

  create: async (dto: CreateOrderDto): Promise<Order> => {
    const { data } = await apiClient.post<Order>('/orders', dto)
    return data
  },

  update: async ({ id, ...dto }: UpdateOrderDto & { id: string }): Promise<Order> => {
    const { data } = await apiClient.patch<Order>(`/orders/${id}`, dto)
    return data
  },

  addItem: async ({
    orderId,
    ...dto
  }: AddOrderItemDto & { orderId: string }): Promise<OrderItem> => {
    const { data } = await apiClient.post<OrderItem>(`/orders/${orderId}/items`, dto)
    return data
  },

  removeItem: async ({
    orderId,
    itemId,
  }: {
    orderId: string
    itemId: string
  }): Promise<void> => {
    await apiClient.delete(`/orders/${orderId}/items/${itemId}`)
  },

  confirm: async (id: string): Promise<Order> => {
    const { data } = await apiClient.post<Order>(`/orders/${id}/confirm`)
    return data
  },

  startPicking: async (id: string): Promise<Order> => {
    const { data } = await apiClient.post<Order>(`/orders/${id}/start-picking`)
    return data
  },

  markPicked: async (id: string): Promise<Order> => {
    const { data } = await apiClient.post<Order>(`/orders/${id}/mark-picked`)
    return data
  },

  pick: async (
    orderId: string,
    dto: {
      commandId: string
      barcode: string
      quantity: number
      orderItemId?: string
      inventoryItemId?: string
      cellId?: string
      lotNumber?: string
    },
  ) => {
    const { data } = await apiClient.post(`/orders/${orderId}/picks`, dto)
    return data as { pickedTotal: number; quantity: number }
  },

  ship: async (orderId: string): Promise<Order> => {
    const { data } = await apiClient.post<Order>(`/orders/${orderId}/ship`, {})
    return data
  },

  shipPicked: async (orderId: string, dto: { commandId: string; allowPartial?: boolean }) => {
    const { data } = await apiClient.post(`/orders/${orderId}/ship`, dto)
    return data as { deducted: number; status: string }
  },

  startPacking: async (id: string): Promise<Order> => {
    const { data } = await apiClient.post<Order>(`/orders/${id}/start-packing`)
    return data
  },

  markPacked: async (id: string): Promise<Order> => {
    const { data } = await apiClient.post<Order>(`/orders/${id}/mark-packed`)
    return data
  },

  deliver: async (id: string): Promise<Order> => {
    const { data } = await apiClient.post<Order>(`/orders/${id}/deliver`)
    return data
  },

  cancel: async (id: string): Promise<Order> => {
    const { data } = await apiClient.post<Order>(`/orders/${id}/cancel`)
    return data
  },

  receive: async (
    orderId: string,
    itemId: string,
    dto: {
      commandId: string
      warehouseId: string
      actualQuantity: number
      lotNumber?: string
      expiryDate?: string
      serialNumber?: string
    },
  ): Promise<{ expected: number; received: number; accepted: number; discrepancy: number; inventoryItemId: string | null; placed: number }> => {
    const { data } = await apiClient.post(`/orders/${orderId}/items/${itemId}/receive`, dto)
    return data
  },

  place: async (
    orderId: string,
    itemId: string,
    dto: { warehouseId: string; inventoryItemId: string; cellId: string },
  ): Promise<{ quantity: number; cellId: string }> => {
    const { data } = await apiClient.post(`/orders/${orderId}/items/${itemId}/place`, dto)
    return data
  },
}
