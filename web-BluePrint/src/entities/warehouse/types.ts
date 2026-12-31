/** The same values as the server (zone.entity.ts): it refuses any other. */
export enum ZoneType {
  STORAGE = 'STORAGE',
  RECEIVING = 'RECEIVING',
  SHIPPING = 'SHIPPING',
  STAGING = 'STAGING',
  RETURNS = 'RETURNS',
  HAZMAT = 'HAZMAT',
  COLD = 'COLD',
}

export const ZONE_TYPE_LABELS: Record<ZoneType, string> = {
  [ZoneType.STORAGE]: 'Хранение',
  [ZoneType.RECEIVING]: 'Приёмка',
  [ZoneType.SHIPPING]: 'Отгрузка',
  [ZoneType.STAGING]: 'Буферная',
  [ZoneType.RETURNS]: 'Возвраты',
  [ZoneType.HAZMAT]: 'Опасные грузы',
  [ZoneType.COLD]: 'Холодное хранение',
}

// --- Warehouse ---

export interface Warehouse {
  id: string
  tenantId: string
  name: string
  code: string
  address?: string
  city?: string
  country?: string
  timezone: string
  isActive: boolean
  settings?: Record<string, unknown>
  createdAt: string
  updatedAt: string
}

export interface CreateWarehouseDto {
  name: string
  code: string
  address?: string
  city?: string
  country?: string
  timezone?: string
  settings?: Record<string, unknown>
}

export interface UpdateWarehouseDto extends Partial<CreateWarehouseDto> {
  isActive?: boolean
}

// --- Zone ---

export interface Zone {
  id: string
  tenantId: string
  warehouseId: string
  name: string
  code: string
  type: ZoneType
  description?: string
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface CreateZoneDto {
  name: string
  code: string
  type?: ZoneType
  description?: string
}

export type UpdateZoneDto = Pick<Zone, 'name' | 'type'>

// --- Cell ---

export interface Cell {
  id: string
  tenantId: string
  warehouseId: string
  zoneId: string
  code: string
  barcode?: string
  aisle?: string
  bay?: string
  level?: string
  position?: string
  maxWeight?: number
  maxVolume?: number
  lengthCm?: number | null
  widthCm?: number | null
  heightCm?: number | null
  isActive: boolean
  isOccupied: boolean
  createdAt: string
  updatedAt: string
}

interface CellSpecDto {
  code: string
  barcode?: string
  aisle?: string
  bay?: string
  level?: string
  position?: string
  maxWeight?: number
  maxVolume?: number
}

/** Left out: stays as it is. Null: removes the limit. */
export interface CellLimits {
  maxWeight?: number | null
  maxVolume?: number | null
  lengthCm?: number | null
  widthCm?: number | null
  heightCm?: number | null
  /** Only cells whose code contains this text. */
  codeContains?: string
}

export interface BulkCreateCellsDto {
  zoneId: string
  cells: CellSpecDto[]
}

export interface BulkCreateCellsResponse {
  created: number
  cells: Cell[]
}

export type CellOccupancyStatus = 'EMPTY' | 'OCCUPIED' | 'INACTIVE'

/** One cell's live occupancy from GET /warehouses/:id/cell-map. */
export interface CellMapItem {
  cellId: string
  cellCode: string
  zoneId: string
  zoneCode: string
  status: CellOccupancyStatus
  statusLabel: string
  itemCount: number
  productCount: number
  totalQuantity: number
  aisle: string | null
  bay: string | null
  level: string | null
  position: string | null
  /** % of the cell's tighter limit; null when a limit or a product measurement is missing. */
  fillPct: number | null
}
