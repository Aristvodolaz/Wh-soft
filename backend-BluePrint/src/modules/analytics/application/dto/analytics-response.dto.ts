import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

// ── Orders Summary ────────────────────────────────────────────────────────────

export class OrdersSummaryDto {
  @ApiProperty({ description: 'Total orders in the period' }) total: number;
  @ApiProperty() draft: number;
  @ApiProperty() confirmed: number;
  @ApiProperty() inPicking: number;
  @ApiProperty() picked: number;
  @ApiProperty() inPacking: number;
  @ApiProperty() packed: number;
  @ApiProperty() shipped: number;
  @ApiProperty() delivered: number;
  @ApiProperty() cancelled: number;
  @ApiProperty() returned: number;
}

// ── Inventory Summary ─────────────────────────────────────────────────────────

export class InventorySummaryDto {
  @ApiProperty({ description: 'Distinct product SKUs in the warehouse' }) totalSkus: number;
  @ApiProperty({ description: 'Sum of all quantity across inventory items' }) totalUnits: number;
  @ApiProperty({ description: 'Items where quantity ≤ product.min_stock_level' })
  lowStockCount: number;
  @ApiProperty({ description: 'Items with quantity = 0' }) outOfStockCount: number;
  @ApiProperty({ description: 'Units held for orders' }) reservedUnits: number;
  @ApiProperty({ description: 'Units not held for orders, expired ones included' })
  availableUnits: number;
  @ApiProperty({ description: 'Units whose expiry date is before today' }) expiredUnits: number;
}

// ── Tasks Summary ─────────────────────────────────────────────────────────────

export class TasksSummaryDto {
  @ApiProperty({ description: 'Tasks created today (00:00 UTC onward)' }) todayTotal: number;
  @ApiProperty() pending: number;
  @ApiProperty() assigned: number;
  @ApiProperty() inProgress: number;
  @ApiProperty() completed: number;
  @ApiProperty() failed: number;
  @ApiProperty() cancelled: number;
}

// ── Warehouse Utilization ─────────────────────────────────────────────────────

export class WarehouseUtilizationDto {
  @ApiProperty() totalCells: number;
  @ApiProperty() occupiedCells: number;
  @ApiProperty({ description: 'Percentage of cells occupied (0–100)' }) utilizationPct: number;
}

// ── Performance: warehouse KPIs and the three optimization modules (30 days) ──

export class ModuleTasksDto {
  @ApiProperty({ description: 'Unfinished tasks now' }) open: number;
  @ApiProperty({ description: 'Completed in the last 30 days' }) completed: number;
  @ApiProperty({ description: 'Average start-to-finish time, minutes', nullable: true })
  avgMinutes: number | null;
  @ApiProperty({ description: 'Median start-to-finish time, minutes', nullable: true })
  medianMinutes: number | null;
}

export class ReplenishmentResultDto extends ModuleTasksDto {
  @ApiProperty({
    description: 'Finished tasks done before the cell was to run out, %',
    nullable: true,
  })
  onTimePct: number | null;
}

export class SlottingResultDto extends ModuleTasksDto {
  @ApiProperty({ description: 'Travel the plan promised for the completed moves, metres' })
  savedTravelM: number;
}

export class LoadingResultDto extends ModuleTasksDto {
  @ApiProperty({ description: 'Average body volume used, %', nullable: true })
  avgVolumePct: number | null;
}

export class PerformanceDto {
  @ApiProperty() warehouseId: string;
  @ApiProperty({
    description: 'Picked order lines without a registered mistake, %; null without picked lines',
    nullable: true,
  })
  pickAccuracyPct: number | null;
  @ApiProperty({ description: 'Order lines picked in the period' }) pickedLines: number;
  @ApiProperty({ description: 'Those of them with a registered mistake' }) wrongLines: number;
  @ApiProperty({
    description: 'Completed / (completed + failed) pick tasks, %; null without pick tasks',
    nullable: true,
  })
  pickTaskSuccessPct: number | null;
  @ApiProperty() picksCompleted: number;
  @ApiProperty() picksFailed: number;
  @ApiProperty({ description: 'Outbound orders shipped in the last 24 hours' }) shippedDay: number;
  @ApiProperty({ description: 'Outbound orders shipped in the last 30 days' }) shippedMonth: number;
  @ApiProperty({ description: 'Average hours from confirmation to shipment', nullable: true })
  avgOrderHours: number | null;
  @ApiProperty({ description: 'Median hours from confirmation to shipment', nullable: true })
  medianOrderHours: number | null;
  @ApiProperty({ description: 'Units issued / average stock over 30 days', nullable: true })
  stockTurnover: number | null;
  @ApiProperty({ description: 'Time on tasks inside shifts / shift time, %', nullable: true })
  staffLoadPct: number | null;
  @ApiProperty({ type: ReplenishmentResultDto }) replenishment: ReplenishmentResultDto;
  @ApiProperty({ type: SlottingResultDto }) slotting: SlottingResultDto;
  @ApiProperty({ type: LoadingResultDto }) loading: LoadingResultDto;
}

// ── Dashboard (composite) ─────────────────────────────────────────────────────

export class DashboardResponseDto {
  @ApiProperty() warehouseId: string;
  @ApiProperty({ description: 'UTC timestamp of the data snapshot' }) generatedAt: string;
  @ApiProperty({ type: OrdersSummaryDto }) orders: OrdersSummaryDto;
  @ApiProperty({ type: InventorySummaryDto }) inventory: InventorySummaryDto;
  @ApiProperty({ type: TasksSummaryDto }) tasks: TasksSummaryDto;
  @ApiProperty({ type: WarehouseUtilizationDto }) utilization: WarehouseUtilizationDto;
}

// ── Employee KPI ──────────────────────────────────────────────────────────────

export class TaskTypeBreakdownDto {
  @ApiPropertyOptional() PICK?: number;
  @ApiPropertyOptional() PACK?: number;
  @ApiPropertyOptional() RECEIVE?: number;
  @ApiPropertyOptional() PUT_AWAY?: number;
  @ApiPropertyOptional() TRANSFER?: number;
  @ApiPropertyOptional() COUNT?: number;
  @ApiPropertyOptional() INSPECT?: number;
  @ApiPropertyOptional() REPLENISH?: number;
  @ApiPropertyOptional() LOAD?: number;
}

export class EmployeeKpiDto {
  @ApiProperty() userId: string;
  @ApiProperty() from: string;
  @ApiProperty() to: string;
  @ApiProperty({ description: 'Total tasks completed in the period' }) tasksCompleted: number;
  @ApiProperty({ description: 'Tasks failed in the period' }) tasksFailed: number;
  @ApiProperty({
    description:
      'Average minutes from the start of the work (or the assignment) to completion; null below 5 timed tasks',
    nullable: true,
  })
  avgCompletionMinutes: number | null;
  @ApiProperty({ description: 'Median of the same minutes', nullable: true })
  medianCompletionMinutes: number | null;
  @ApiProperty({
    description: 'Task success rate — completed / (completed + failed). Not the picking accuracy.',
    nullable: true,
  })
  accuracyRate: number | null;
  @ApiProperty({ type: TaskTypeBreakdownDto }) byType: TaskTypeBreakdownDto;
}
