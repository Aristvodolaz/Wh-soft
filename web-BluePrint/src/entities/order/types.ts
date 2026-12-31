export enum OrderType {
  INBOUND = 'INBOUND',
  OUTBOUND = 'OUTBOUND',
}

export enum OrderStatus {
  DRAFT = 'DRAFT',
  CONFIRMED = 'CONFIRMED',
  IN_PICKING = 'IN_PICKING',
  PICKED = 'PICKED',
  IN_PACKING = 'IN_PACKING',
  PACKED = 'PACKED',
  SHIPPED = 'SHIPPED',
  DELIVERED = 'DELIVERED',
  CANCELLED = 'CANCELLED',
  RETURNED = 'RETURNED',
}

export interface OrderItem {
  id: string
  orderId: string
  productId: string
  requestedQuantity: number
  pickedQuantity?: number
  shippedQuantity?: number
  notes?: string
  // Populated
  product?: {
    id: string
    sku: string
    name: string
    barcode?: string | null
    unit?: string
  }
}

export interface Order {
  id: string
  tenantId: string
  warehouseId: string
  orderNumber?: string
  type: OrderType
  status: OrderStatus
  customerName?: string
  customerEmail?: string
  customerPhone?: string
  shippingAddress?: Record<string, unknown>
  notes?: string
  priority: number
  expectedAt?: string
  confirmedAt?: string
  shippedAt?: string
  deliveredAt?: string
  cancelledAt?: string
  createdBy?: string
  confirmedBy?: string
  metadata?: Record<string, unknown>
  items: OrderItem[]
  createdAt: string
  updatedAt: string
}

/** One receipt of a supply line, or a refusal to receive it (accepted 0 with a note). */
export interface OrderReceipt {
  id: string
  orderItemId: string
  sku: string
  productName: string
  expectedQuantity: number
  accepted: number
  /** Still missing after this receipt; negative means a surplus. */
  discrepancy: number
  /** The line was closed early: the discrepancy is its shortage. */
  closesLine: boolean
  note: string | null
  lotNumber: string | null
  serialNumber: string | null
  expiryDate: string | null
  performedByName: string | null
  createdAt: string | null
}

export interface CreateOrderItemDto {
  productId: string
  requestedQuantity: number
  notes?: string
}

export interface CreateOrderDto {
  warehouseId: string
  type?: OrderType
  orderNumber?: string
  customerName?: string
  customerEmail?: string
  customerPhone?: string
  shippingAddress?: Record<string, unknown>
  notes?: string
  priority?: number
  expectedAt?: string
  items?: CreateOrderItemDto[]
}

export interface UpdateOrderDto {
  type?: OrderType
  orderNumber?: string
  customerName?: string
  customerEmail?: string
  customerPhone?: string
  shippingAddress?: Record<string, unknown>
  notes?: string
  priority?: number
  expectedAt?: string
}

export interface AddOrderItemDto {
  productId: string
  requestedQuantity: number
  notes?: string
}

/** Human-readable status labels */
export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  [OrderStatus.DRAFT]: 'Черновик',
  [OrderStatus.CONFIRMED]: 'Подтверждён',
  [OrderStatus.IN_PICKING]: 'В сборке',
  [OrderStatus.PICKED]: 'Собран',
  [OrderStatus.IN_PACKING]: 'В упаковке',
  [OrderStatus.PACKED]: 'Упакован',
  [OrderStatus.SHIPPED]: 'Отгружен',
  [OrderStatus.DELIVERED]: 'Доставлен',
  [OrderStatus.CANCELLED]: 'Отменён',
  [OrderStatus.RETURNED]: 'Возврат',
}

/** DELIVERED is the end of the way for both types: the goods reached the client, or the supply was received. */
export const orderStatusLabel = (order: Pick<Order, 'type' | 'status'>): string =>
  order.type === OrderType.INBOUND && order.status === OrderStatus.DELIVERED ? 'Завершён' : ORDER_STATUS_LABELS[order.status]

export const PICK_ERROR_TYPES = {
  MIX_UP: 'Пересорт',
  SHORTAGE: 'Недовложение',
  SURPLUS: 'Излишек',
  WRONG_ITEM: 'Неверный артикул',
  WRONG_LOT: 'Неверная партия',
  WRONG_SERIAL: 'Неверный серийный номер',
} as const
export type PickErrorType = keyof typeof PICK_ERROR_TYPES

export const PICK_ERROR_STAGES = {
  AFTER_PICKING: 'После комплектации',
  CONTROL: 'При контроле',
  AFTER_SHIPMENT: 'После отгрузки',
} as const
export type PickErrorStage = keyof typeof PICK_ERROR_STAGES

export interface OrderPick {
  id: string
  orderItemId: string
  sku: string
  productName: string
  quantity: number
  shippedQuantity: number
  cellCode: string | null
  lotNumber: string | null
  serialNumber: string | null
  taskId: string | null
  createdAt: string
}

export interface RegisterPickErrorDto {
  pickId: string
  type: PickErrorType
  stage: PickErrorStage
  quantity: number
  note?: string
}

export interface PickError extends Omit<RegisterPickErrorDto, 'note'> {
  id: string
  orderItemId: string
  sku: string
  productName: string
  note: string | null
  /** Who registered it, not who made it. */
  registeredByName: string | null
  createdAt: string
}
