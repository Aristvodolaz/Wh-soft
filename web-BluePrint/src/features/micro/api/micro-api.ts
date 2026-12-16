import { apiClient } from '@/shared/api'

export type StockStatus = 'OUT_OF_STOCK' | 'LOW' | 'IN_STOCK'
export type MicroUnit = 'PIECE' | 'BOX' | 'PALLET'

export interface MicroProduct {
  id: string
  sku: string
  name: string
  barcode: string | null
  unit: string
  lowStockThreshold: number
  quantity: number
  reserved: number
  available: number
  status: StockStatus
  createdAt: string
}

export interface MicroMovement {
  id: string
  type: string
  quantity: number
  reason: string | null
  isOpeningBalance: boolean
  createdAt: string
  productId: string
  productName: string
  sku: string
  performedBy: string | null
  performedByName: string | null
}

export interface MicroSummary {
  organizationName: string | null
  productCount: number
  lowStockCount: number
  outOfStockCount: number
  recent: MicroMovement[]
}

export interface CreateMicroProductInput {
  idempotencyKey: string
  name: string
  sku?: string
  barcode?: string
  unit?: MicroUnit
  openingBalance: number
  lowStockThreshold?: number
}

export interface StockCommandInput {
  idempotencyKey: string
  productId: string
  quantity: number
  note?: string
}

export interface CommandResult {
  product: MicroProduct
  movementId: string | null
  /** True when the same idempotency key was already applied: nothing changed this time. */
  replayed: boolean
}

export interface OrganizationCapabilities {
  operationalProfile: 'MICRO' | 'BUSINESS' | 'WMS'
  subscriptionStatus: string
  trialEndsAt: string | null
  readOnly: boolean
  capabilities: string[]
}

export const microApi = {
  summary: async (): Promise<MicroSummary> => (await apiClient.get<MicroSummary>('/micro/summary')).data,

  listProducts: async (params?: { search?: string; limit?: number; offset?: number }) =>
    (await apiClient.get<{ items: MicroProduct[]; total: number }>('/micro/products', { params })).data,

  getProduct: async (id: string): Promise<MicroProduct> => (await apiClient.get<MicroProduct>(`/micro/products/${id}`)).data,

  createProduct: async (input: CreateMicroProductInput): Promise<CommandResult> =>
    (await apiClient.post<CommandResult>('/micro/products', input)).data,

  receive: async ({ productId, ...body }: StockCommandInput): Promise<CommandResult> =>
    (await apiClient.post<CommandResult>(`/micro/products/${productId}/receive`, body)).data,

  issue: async ({ productId, ...body }: StockCommandInput): Promise<CommandResult> =>
    (await apiClient.post<CommandResult>(`/micro/products/${productId}/issue`, body)).data,

  history: async (params?: { productId?: string; cursor?: string; limit?: number }) =>
    (await apiClient.get<{ items: MicroMovement[]; nextCursor: string | null }>('/micro/movements', { params })).data,

  capabilities: async (): Promise<OrganizationCapabilities> =>
    (await apiClient.get<OrganizationCapabilities>('/organization/capabilities')).data,
}
