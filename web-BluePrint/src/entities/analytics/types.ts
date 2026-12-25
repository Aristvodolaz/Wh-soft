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
}

/** Last 30 days; `open` is now. */
export interface Performance {
  pickAccuracyPct: number | null
  picksCompleted: number
  picksFailed: number
  shippedDay: number
  shippedMonth: number
  medianOrderHours: number | null
  replenishment: ModuleTasks
  slotting: ModuleTasks & { savedTravelM: number }
  loading: ModuleTasks & { avgVolumePct: number | null }
}

export type ReportKind = 'stock' | 'movements' | 'orders' | 'employees' | 'kpi'

export interface Report {
  title: string
  header: string[]
  rows: Array<Array<string | number | null>>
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
  accuracyRate: number | null
  /** API: record of completed counts by type; tests may use TaskTypeBreakdown[] */
  byType: TaskTypeBreakdown[] | EmployeeKpiByTypeRecord
}
