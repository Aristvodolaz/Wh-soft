import { apiClient } from '@/shared/api'
import type {
  Order,
  OrderItem,
  OrderReceipt,
  CreateOrderDto,
  UpdateOrderDto,
  AddOrderItemDto,
  OrderType,
  OrderStatus,
  OrderPick,
  PickError,
  RegisterPickErrorDto,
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
    // An empty form field is «not filled in»; the server refuses '' as a number, e-mail or date.
    const filled = Object.fromEntries(Object.entries(dto).filter(([, value]) => value !== ''))
    if (dto.expectedAt) filled.expectedAt = new Date(dto.expectedAt).toISOString()
    const { data } = await apiClient.post<Order>('/orders', filled)
    return data
  },

  update: async ({ id, ...dto }: UpdateOrderDto & { id: string }): Promise<Order> => {
    // An emptied date is cleared with null: the server refuses '' as a date.
    const expectedAt = dto.expectedAt === undefined ? undefined : dto.expectedAt ? new Date(dto.expectedAt).toISOString() : null
    const { data } = await apiClient.patch<Order>(`/orders/${id}`, { ...dto, expectedAt })
    return data
  },

  receipts: async (id: string): Promise<OrderReceipt[]> => {
    const { data } = await apiClient.get<OrderReceipt[]>(`/orders/${id}/receipts`)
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

  closeRemainder: async (id: string): Promise<Order> => {
    const { data } = await apiClient.post<Order>(`/orders/${id}/close-remainder`)
    return data
  },

  pickErrors: async (orderId: string): Promise<{ picks: OrderPick[]; errors: PickError[] }> => {
    const { data } = await apiClient.get(`/orders/${orderId}/pick-errors`)
    return data
  },

  registerPickError: async (orderId: string, dto: RegisterPickErrorDto): Promise<void> => {
    await apiClient.post(`/orders/${orderId}/pick-errors`, dto)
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
      /** The rest of the line will not come: its receiving task closes. */
      closeLine?: boolean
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
