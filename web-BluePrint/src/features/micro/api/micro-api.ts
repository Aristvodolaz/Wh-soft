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
  zoneId?: string
}

export interface StockCommandInput {
  idempotencyKey: string
  productId: string
  quantity: number
  note?: string
  zoneId?: string
}

export interface MicroCell {
  code: string
  rack: number
  level: number
  position: number
}

export interface AddRacksInput {
  zoneId: string
  racks: number
  levels: number
  cellsPerLevel: number
}

export interface MicroZone {
  racks: number
  cells: number
  id: string
  code: string
  name: string
  products: number
  quantity: number
}

export type AbcClass = 'A' | 'B' | 'C'
export type XyzClass = 'X' | 'Y' | 'Z'

export interface AbcXyzItem {
  productId: string
  name: string
  sku: string
  total: number
  weeklyAverage: number
  share: number
  cumulativeShare: number
  abc: AbcClass
  cv: number
  xyz: XyzClass
}

export interface AbcXyzResult {
  weeks: number
  total: number
  items: AbcXyzItem[]
  counts: Record<AbcClass, number>
  stability: Record<XyzClass, number>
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
  licenseEndsAt?: string | null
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

  listZones: async (): Promise<{ items: MicroZone[] }> => (await apiClient.get<{ items: MicroZone[] }>('/micro/zones')).data,

  createZone: async (input: { name: string; code: string }): Promise<MicroZone> =>
    (await apiClient.post<MicroZone>('/micro/zones', input)).data,

  listCells: async (zoneId: string): Promise<{ items: MicroCell[] }> =>
    (await apiClient.get<{ items: MicroCell[] }>(`/micro/zones/${zoneId}/cells`)).data,

  addRacks: async ({ zoneId, ...body }: AddRacksInput): Promise<{ created: number; firstCode: string; lastCode: string }> =>
    (await apiClient.post<{ created: number; firstCode: string; lastCode: string }>(`/micro/zones/${zoneId}/racks`, body)).data,

  abcXyz: async (): Promise<AbcXyzResult> => (await apiClient.get<AbcXyzResult>('/micro/analysis/abc-xyz')).data,
}
