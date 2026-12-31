export interface OrdersSummary {
  total: number
  draft: number
  confirmed: number
  inPicking: number
  picked: number
  inPacking: number
  packed: number
  shipped: number
  delivered: number
  cancelled: number
  returned: number
}

export interface InventorySummary {
  totalSkus: number
  totalUnits: number
  lowStockCount: number
  outOfStockCount: number
  reservedUnits: number
  availableUnits: number
  expiredUnits: number
}

export interface TasksSummary {
  todayTotal: number
  pending: number
  assigned: number
  inProgress: number
  completed: number
  failed: number
  cancelled: number
}

export interface WarehouseUtilization {
  totalCells: number
  occupiedCells: number
  utilizationPct: number
}

export interface ModuleTasks {
  open: number
  completed: number
  avgMinutes: number | null
  medianMinutes: number | null
}

/** Last 30 days; `open` is now. */
export interface Performance {
  /** Picked order lines without a registered mistake, %. */
  pickAccuracyPct: number | null
  pickedLines: number
  wrongLines: number
  /** Pick tasks completed without a failure, %. */
  pickTaskSuccessPct: number | null
  picksCompleted: number
  picksFailed: number
  shippedDay: number
  shippedMonth: number
  avgOrderHours: number | null
  medianOrderHours: number | null
  stockTurnover: number | null
  staffLoadPct: number | null
  replenishment: ModuleTasks & { onTimePct: number | null }
  slotting: ModuleTasks & { savedTravelM: number }
  loading: ModuleTasks & { avgVolumePct: number | null }
}

export type ReportKind =
  | 'stock'
  | 'movements'
  | 'orders'
  | 'receipts'
  | 'shipments'
  | 'counts'
  | 'pick-errors'
  | 'employees'
  | 'kpi'
  | 'optimization'

export interface Report {
  title: string
  header: string[]
  rows: Array<Array<string | number | null>>
  /** Numbers of the columns with dates, DD.MM.YYYY or DD.MM.YYYY HH:MM in `timeZone`. */
  dates: number[]
  timeZone: string
  generatedAt: string
}

export interface DashboardData {
  warehouseId: string
  generatedAt: string
  orders: OrdersSummary
  inventory: InventorySummary
  tasks: TasksSummary
  utilization: WarehouseUtilization
}

export interface TaskTypeBreakdown {
  type: string
  completed: number
  failed: number
}

/** Backend KPI: completed count per task type (e.g. { PICK: 10, PACK: 3 }) */
export type EmployeeKpiByTypeRecord = Partial<Record<string, number>>

export interface EmployeeKpi {
  userId: string
  from: string
  to: string
  tasksCompleted: number
  tasksFailed: number
  avgCompletionMinutes: number | null
  medianCompletionMinutes: number | null
  accuracyRate: number | null
  /** API: record of completed counts by type; tests may use TaskTypeBreakdown[] */
  byType: TaskTypeBreakdown[] | EmployeeKpiByTypeRecord
}
