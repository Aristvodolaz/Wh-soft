import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiConsumes, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import { Roles } from '../../../../shared/decorators/roles.decorator';
import { WarehouseSelfScoped } from '../../../../shared/decorators/warehouse-self-scoped.decorator';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { RolesGuard } from '../../../../shared/guards/roles.guard';
import { Role } from '../../../../shared/types/role.enum';
import {
  AllowWhenReadOnly,
  RequirePlanModule,
} from '../../../../shared/subscription/subscription.decorators';
import { PlanModule } from '../../../organization/domain/plan';
import {
  ApplySlottingDto,
  LiveQueryDto,
  LoadingPlanDto,
  LoadingTaskDto,
  ReplenishmentQueryDto,
  ReplenishmentSettingsDto,
  SaveVehicleDto,
  SlottingQueryDto,
  SlottingSettingsDto,
  ValidatePlacementDto,
  WorkloadQueryDto,
} from '../../application/dto/optimization.dto';
import { DemandHistoryService } from '../../application/services/demand-history.service';
import { LoadingService } from '../../application/services/loading.service';
import { ReplenishmentService } from '../../application/services/replenishment.service';
import { SlottingService } from '../../application/services/slotting.service';
import { VehiclesService } from '../../application/services/vehicles.service';
import { WorkforceService } from '../../application/services/workforce.service';

const READ = [Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST] as const;
const WRITE = [Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER] as const;

@ApiTags('optimization')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller('optimization')
export class OptimizationController {
  constructor(
    private readonly replenishment: ReplenishmentService,
    private readonly slotting: SlottingService,
    private readonly workforce: WorkforceService,
    private readonly loading: LoadingService,
    private readonly history: DemandHistoryService,
    private readonly vehicles: VehiclesService,
  ) {}

  // ── 1. Predictive replenishment ───────────────────────────────────────────────

  @Get('warehouses/:warehouseId/replenishment/forecast')
  @RequirePlanModule(PlanModule.REPLENISHMENT)
  @Roles(...READ)
  @ApiOperation({
    summary: 'Прогноз времени до обнуления остатка',
    description:
      'Экспоненциальное сглаживание с α (и γ), подбираемыми под каждый SKU минимизацией MSE на окне 90 дней, ' +
      'плюс мультипликативная недельная сезонность (если она статистически оправдана).',
  })
  replenishmentForecast(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Query() q: ReplenishmentQueryDto,
  ) {
    return this.replenishment.forecast(user.tenantId, warehouseId, q);
  }

  @Post('warehouses/:warehouseId/replenishment/tasks')
  @RequirePlanModule(PlanModule.REPLENISHMENT)
  @Roles(...WRITE)
  @HttpCode(201)
  @ApiOperation({ summary: 'Создать задания REPLENISH до обнуления (идемпотентно по SKU)' })
  generateReplenishment(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Query() q: ReplenishmentQueryDto,
  ) {
    return this.replenishment.generateTasks(user.tenantId, warehouseId, q);
  }

  @Get('warehouses/:warehouseId/replenishment/settings')
  @RequirePlanModule(PlanModule.REPLENISHMENT)
  @Roles(...READ)
  @ApiOperation({ summary: 'Настройка автоматического пополнения склада' })
  replenishmentSettings(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
  ) {
    return this.replenishment.settings(user.tenantId, warehouseId);
  }

  @Put('warehouses/:warehouseId/replenishment/settings')
  @RequirePlanModule(PlanModule.REPLENISHMENT)
  @Roles(...WRITE)
  @ApiOperation({ summary: 'Изменить настройку автоматического пополнения склада' })
  saveReplenishmentSettings(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Body() dto: ReplenishmentSettingsDto,
  ) {
    return this.replenishment.saveSettings(user.tenantId, warehouseId, dto);
  }

  @Get('warehouses/:warehouseId/replenishment/accuracy')
  @RequirePlanModule(PlanModule.REPLENISHMENT)
  @Roles(...READ)
  @ApiOperation({
    summary: 'Проверка прогноза на истории склада',
    description:
      'До четырёх окон: 90 дней расчёта, следующие 7 дней сравнения с фактом. Нужно не меньше 97 дней истории.',
  })
  async replenishmentAccuracy(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
  ) {
    const report = await this.replenishment.accuracy(user.tenantId, warehouseId);
    // The list by product can hold thousands of rows; the command line report has it.
    return { ...report, skus: undefined };
  }

  @Get('warehouses/:warehouseId/demand-history')
  @RequirePlanModule(PlanModule.REPLENISHMENT)
  @Roles(...READ)
  @ApiOperation({ summary: 'Загруженная история спроса: период, товары, строки' })
  demandHistory(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
  ) {
    return this.history.summary(user.tenantId, warehouseId);
  }

  @Post('warehouses/:warehouseId/demand-history')
  @RequirePlanModule(PlanModule.REPLENISHMENT)
  @Roles(...WRITE)
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 20 * 1024 * 1024, files: 1 } }))
  @ApiConsumes('multipart/form-data')
  @ApiOperation({
    summary: 'Загрузить историю спроса из CSV',
    description:
      'Столбцы: артикул, дата, количество. dryRun=true только проверяет файл: ошибки, выбросы, пропущенные дни.',
  })
  importDemandHistory(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Query('dryRun') dryRun?: string,
    @UploadedFile() file?: { buffer: Buffer },
  ) {
    if (!file) throw AppException.unprocessable('Выберите файл CSV');
    return this.history.importCsv(user.tenantId, warehouseId, file.buffer, dryRun === 'true');
  }

  @Delete('warehouses/:warehouseId/demand-history')
  @RequirePlanModule(PlanModule.REPLENISHMENT)
  @Roles(...WRITE)
  @HttpCode(204)
  @ApiOperation({ summary: 'Удалить загруженную историю спроса склада' })
  clearDemandHistory(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
  ) {
    return this.history.clear(user.tenantId, warehouseId);
  }

  // ── 2. Dynamic slotting ───────────────────────────────────────────────────────

  @Get('warehouses/:warehouseId/slotting/plan')
  @RequirePlanModule(PlanModule.SLOTTING)
  @Roles(...READ)
  @ApiOperation({
    summary: 'ABC/XYZ-матрица и план размещения, минимизирующий пробег персонала',
    description:
      'Жёсткие ограничения (вес/объём ячейки) блокируют назначение, мягкие (эргономика) дают предупреждения.',
  })
  slottingPlan(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Query() q: SlottingQueryDto,
  ) {
    return this.slotting.plan(user.tenantId, warehouseId, q);
  }

  @Get('warehouses/:warehouseId/slotting/settings')
  @RequirePlanModule(PlanModule.SLOTTING)
  @Roles(...READ)
  @ApiOperation({ summary: 'Пороги классов ABC/XYZ и ярусы золотой зоны склада' })
  slottingSettings(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
  ) {
    return this.slotting.settings(user.tenantId, warehouseId);
  }

  @Put('warehouses/:warehouseId/slotting/settings')
  @RequirePlanModule(PlanModule.SLOTTING)
  @Roles(...WRITE)
  @ApiOperation({ summary: 'Изменить пороги классов и ярусы золотой зоны склада' })
  saveSlottingSettings(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Body() dto: SlottingSettingsDto,
  ) {
    return this.slotting.saveSettings(user.tenantId, warehouseId, dto);
  }

  @Get('warehouses/:warehouseId/slotting/effect')
  @RequirePlanModule(PlanModule.SLOTTING)
  @Roles(...READ)
  @ApiOperation({ summary: 'Прогноз и факт выполненных перемещений за 90 дней' })
  slottingEffect(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
  ) {
    return this.slotting.effect(user.tenantId, warehouseId);
  }

  @Post('warehouses/:warehouseId/slotting/validate')
  @RequirePlanModule(PlanModule.SLOTTING)
  @AllowWhenReadOnly()
  @Roles(...READ)
  @HttpCode(200)
  @ApiOperation({ summary: 'Двухуровневая проверка назначения «товар → ячейка»' })
  validatePlacement(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Body() dto: ValidatePlacementDto,
  ) {
    return this.slotting.validate(user.tenantId, warehouseId, dto.productId, dto.cellId);
  }

  @Post('warehouses/:warehouseId/slotting/apply')
  @RequirePlanModule(PlanModule.SLOTTING)
  @Roles(...WRITE)
  @HttpCode(201)
  @ApiOperation({ summary: 'Создать задания TRANSFER по лучшим перемещениям плана' })
  applySlotting(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Body() dto: ApplySlottingDto,
  ) {
    return this.slotting.apply(user.tenantId, warehouseId, dto);
  }

  // ── 3. Workforce load ─────────────────────────────────────────────────────────

  @Get('warehouses/:warehouseId/workforce/forecast')
  @RequirePlanModule(PlanModule.WORKFORCE)
  @Roles(...READ)
  @ApiOperation({
    summary: 'Прогноз загрузки персонала',
    description:
      'Нормы времени по типам задач калибруются регрессией на данных склада; персональный коэффициент = факт/норматив за 30 смен.',
  })
  @ApiQuery({ name: 'shiftMinutes', required: false })
  workforceForecast(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Query() q: WorkloadQueryDto,
  ) {
    return this.workforce.forecast(user.tenantId, warehouseId, q);
  }

  @Get('warehouses/:warehouseId/workforce/live')
  @RequirePlanModule(PlanModule.WORKFORCE)
  @Roles(...READ)
  @ApiOperation({
    summary: 'Загрузка сотрудников сейчас',
    description:
      'Текущая задача, очередь, факт против норматива за смену, рейтинг за 30 дней и предупреждения: ' +
      'перегрузка, недогрузка, сотрудник не брал задачу дольше idleMinutes.',
  })
  workforceLive(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Query() q: LiveQueryDto,
  ) {
    return this.workforce.live(user.tenantId, warehouseId, q);
  }

  // ── 4. 3D vehicle loading ─────────────────────────────────────────────────────

  @Post('loading/plan')
  @RequirePlanModule(PlanModule.LOADING)
  @WarehouseSelfScoped()
  @AllowWhenReadOnly()
  @Roles(...WRITE)
  @HttpCode(200)
  @ApiOperation({
    summary: '3D-загрузка транспорта',
    description:
      'Гильотинная эвристика, 6 ориентаций, «тяжёлое под лёгким», контроль центра тяжести и осей, LIFO по маршруту. ' +
      'Груз — явным списком `cargo` и/или строками заказов `orders` (позиция заказа в маршруте = номер остановки).',
  })
  loadingPlan(@CurrentUser() user: JwtPayload, @Body() dto: LoadingPlanDto) {
    return this.loading.plan(user.tenantId, dto);
  }

  @Post('warehouses/:warehouseId/loading/tasks')
  @RequirePlanModule(PlanModule.LOADING)
  @Roles(...WRITE)
  @HttpCode(200)
  @ApiOperation({
    summary: 'Задание «Погрузка» с пошаговой схемой для ТСД',
    description:
      'dryRun=true только считает схему. Задание не создаётся, если помещаются не все места.',
  })
  loadingTask(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Body() dto: LoadingTaskDto,
  ) {
    return this.loading.createTask(user.tenantId, warehouseId, dto);
  }

  @Get('vehicles')
  @RequirePlanModule(PlanModule.LOADING)
  @WarehouseSelfScoped()
  @Roles(...READ)
  @ApiOperation({ summary: 'Справочник транспорта' })
  listVehicles(@CurrentUser() user: JwtPayload) {
    return this.vehicles.list(user.tenantId);
  }

  @Post('vehicles')
  @RequirePlanModule(PlanModule.LOADING)
  @WarehouseSelfScoped()
  @Roles(...WRITE)
  @ApiOperation({ summary: 'Добавить машину' })
  createVehicle(@CurrentUser() user: JwtPayload, @Body() dto: SaveVehicleDto) {
    return this.vehicles.save(user.tenantId, dto);
  }

  @Put('vehicles/:vehicleId')
  @RequirePlanModule(PlanModule.LOADING)
  @WarehouseSelfScoped()
  @Roles(...WRITE)
  @ApiOperation({ summary: 'Изменить машину' })
  updateVehicle(
    @CurrentUser() user: JwtPayload,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() dto: SaveVehicleDto,
  ) {
    return this.vehicles.save(user.tenantId, dto, vehicleId);
  }

  @Delete('vehicles/:vehicleId')
  @RequirePlanModule(PlanModule.LOADING)
  @WarehouseSelfScoped()
  @Roles(...WRITE)
  @HttpCode(204)
  @ApiOperation({ summary: 'Убрать машину из справочника' })
  archiveVehicle(
    @CurrentUser() user: JwtPayload,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
  ) {
    return this.vehicles.archive(user.tenantId, vehicleId);
  }
}
