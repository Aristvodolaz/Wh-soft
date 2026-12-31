import {
  Controller,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import { Roles } from '../../../../shared/decorators/roles.decorator';
import { WarehouseSelfScoped } from '../../../../shared/decorators/warehouse-self-scoped.decorator';
import { RolesGuard } from '../../../../shared/guards/roles.guard';
import { Role } from '../../../../shared/types/role.enum';
import { AnalyticsService } from '../../application/services/analytics.service';
import {
  REPORT_KINDS,
  ReportDto,
  ReportKind,
  ReportsService,
} from '../../application/services/reports.service';
import {
  DashboardResponseDto,
  EmployeeKpiDto,
  InventorySummaryDto,
  OrdersSummaryDto,
  PerformanceDto,
  TasksSummaryDto,
  WarehouseUtilizationDto,
} from '../../application/dto/analytics-response.dto';

@ApiTags('analytics')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller('analytics')
export class AnalyticsController {
  constructor(
    private readonly analyticsService: AnalyticsService,
    private readonly reports: ReportsService,
  ) {}

  // ── Composite dashboard ───────────────────────────────────────────────────────

  @Get('dashboard')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({
    summary: 'Обзорный дашборд склада',
    description:
      'Возвращает сводку по заказам (за последние 30 дней), текущие остатки, задачи (на сегодня) ' +
      'и загруженность ячеек для указанного склада в одном запросе.',
  })
  @ApiQuery({ name: 'warehouseId', type: String, required: true })
  @ApiOkResponse({ type: DashboardResponseDto })
  getDashboard(
    @CurrentUser() user: JwtPayload,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
  ): Promise<DashboardResponseDto> {
    return this.analyticsService.getDashboard(user.tenantId, warehouseId);
  }

  // ── Individual drill-downs ────────────────────────────────────────────────────

  @Get('orders')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'Сводка по заказам (за последние 30 дней)' })
  @ApiQuery({ name: 'warehouseId', type: String, required: true })
  @ApiOkResponse({ type: OrdersSummaryDto })
  getOrdersSummary(
    @CurrentUser() user: JwtPayload,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
  ): Promise<OrdersSummaryDto> {
    return this.analyticsService.getOrdersSummary(user.tenantId, warehouseId);
  }

  @Get('inventory')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({
    summary:
      'Сводка по инвентаризации — товары, ед. хранения, низкие остатки и отсутствие на складе',
  })
  @ApiQuery({ name: 'warehouseId', type: String, required: true })
  @ApiOkResponse({ type: InventorySummaryDto })
  getInventorySummary(
    @CurrentUser() user: JwtPayload,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
  ): Promise<InventorySummaryDto> {
    return this.analyticsService.getInventorySummary(user.tenantId, warehouseId);
  }

  @Get('tasks')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'Статистика задач на сегодня по статусам' })
  @ApiQuery({ name: 'warehouseId', type: String, required: true })
  @ApiOkResponse({ type: TasksSummaryDto })
  getTasksSummary(
    @CurrentUser() user: JwtPayload,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
  ): Promise<TasksSummaryDto> {
    return this.analyticsService.getTasksSummary(user.tenantId, warehouseId);
  }

  @Get('utilization')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'Заполненность ячеек склада (% занятых)' })
  @ApiQuery({ name: 'warehouseId', type: String, required: true })
  @ApiOkResponse({ type: WarehouseUtilizationDto })
  getUtilization(
    @CurrentUser() user: JwtPayload,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
  ): Promise<WarehouseUtilizationDto> {
    return this.analyticsService.getWarehouseUtilization(user.tenantId, warehouseId);
  }

  @Get('performance')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({
    summary:
      'Точность комплектации, успешность заданий, скорость обработки заказов, оборачиваемость, загрузка ' +
      'персонала и итоги трёх модулей оптимизации за 30 дней',
  })
  @ApiQuery({ name: 'warehouseId', type: String, required: true })
  @ApiOkResponse({ type: PerformanceDto })
  getPerformance(
    @CurrentUser() user: JwtPayload,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
  ): Promise<PerformanceDto> {
    return this.analyticsService.getPerformance(user.tenantId, warehouseId);
  }

  @Get('reports/:kind')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({
    summary:
      'Строки отчёта для выгрузки: остатки, операции, заказы, приёмка, отгрузка, KPI и другие',
  })
  @ApiParam({ name: 'kind', enum: REPORT_KINDS })
  @ApiQuery({ name: 'warehouseId', type: String, required: true })
  @ApiQuery({
    name: 'from',
    required: false,
    example: '2026-12-01',
    description: 'Первый день; для остатков не нужен',
  })
  @ApiQuery({
    name: 'to',
    required: false,
    example: '2026-12-24',
    description: 'Последний день включительно',
  })
  @ApiOkResponse({ type: ReportDto })
  getReport(
    @CurrentUser() user: JwtPayload,
    @Param('kind', new ParseEnumPipe(REPORT_KINDS)) kind: ReportKind,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ): Promise<ReportDto> {
    return this.reports.build(user.tenantId, warehouseId, kind, from, to);
  }

  // ── Employee KPI ──────────────────────────────────────────────────────────────

  @Get('employees/:userId/kpi')
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({
    summary: 'KPI эффективности сотрудника за период',
    description:
      'Количество выполненных и сорванных заданий, среднее и медианное время от начала работы, успешность ' +
      'и разбивка по типам. Задание относится к дню завершения. Дата без времени — целый день организации.',
  })
  @ApiParam({ name: 'userId', type: String })
  @ApiQuery({
    name: 'from',
    type: String,
    required: true,
    example: '2026-03-01T00:00:00Z',
    description: 'Inclusive start (ISO 8601)',
  })
  @ApiQuery({
    name: 'to',
    type: String,
    required: false,
    example: '2026-03-17T00:00:00Z',
    description: 'Exclusive end (ISO 8601). Defaults to now.',
  })
  @ApiOkResponse({ type: EmployeeKpiDto })
  getEmployeeKpi(
    @CurrentUser() user: JwtPayload,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Query('from') from: string,
    @Query('to') to?: string,
  ): Promise<EmployeeKpiDto> {
    return this.analyticsService.getEmployeeKpi(
      user.tenantId,
      userId,
      from,
      to,
      user.read_warehouses,
    );
  }
}
