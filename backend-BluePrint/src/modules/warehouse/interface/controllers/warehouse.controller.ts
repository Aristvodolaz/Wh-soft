import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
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
import { WarehouseService } from '../../application/services/warehouse.service';
import { CellMapItem, CellMapService } from '../../application/services/cell-map.service';
import {
  BulkCreateCellsDto,
  UpdateCellLimitsDto,
} from '../../application/dto/bulk-create-cells.dto';
import { CreateWarehouseDto } from '../../application/dto/create-warehouse.dto';
import { CreateZoneDto, UpdateZoneDto } from '../../application/dto/create-zone.dto';
import { UpdateWarehouseDto } from '../../application/dto/update-warehouse.dto';
import {
  BulkCreateCellsResponseDto,
  CellResponseDto,
  WarehouseResponseDto,
  ZoneResponseDto,
} from '../../application/dto/warehouse-response.dto';
import { ListPageDto } from '../../../../shared/dto/list-page.dto';

@ApiTags('warehouses')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller('warehouses')
export class WarehouseController {
  constructor(
    private readonly warehouseService: WarehouseService,
    private readonly cellMap: CellMapService,
  ) {}

  // ── Warehouses ──────────────────────────────────────────────────────────────

  @Get()
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'Список всех складов организации' })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiOkResponse({ type: ListPageDto })
  listWarehouses(
    @CurrentUser() user: JwtPayload,
    @Query('search') search?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<{ items: WarehouseResponseDto[]; nextCursor: string | null }> {
    const parsed = limit === undefined ? undefined : Number(limit);
    return this.warehouseService.listWarehouses(user.tenantId, {
      search,
      cursor,
      limit: Number.isInteger(parsed) ? parsed : undefined,
      allowedWarehouseIds: Array.isArray(user.read_warehouses) ? user.read_warehouses : null,
    });
  }

  @Post()
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN)
  @ApiOperation({ summary: 'Создать новый склад' })
  @ApiCreatedResponse({ type: WarehouseResponseDto })
  createWarehouse(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateWarehouseDto,
  ): Promise<WarehouseResponseDto> {
    return this.warehouseService.createWarehouse(user.tenantId, dto);
  }

  @Get(':warehouseId')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'Получить данные склада по ID' })
  @ApiParam({ name: 'warehouseId', type: String, format: 'uuid' })
  @ApiOkResponse({ type: WarehouseResponseDto })
  getWarehouse(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
  ): Promise<WarehouseResponseDto> {
    return this.warehouseService.getWarehouse(user.tenantId, warehouseId);
  }

  @Patch(':warehouseId')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN)
  @ApiOperation({ summary: 'Обновить данные склада' })
  @ApiParam({ name: 'warehouseId', type: String, format: 'uuid' })
  @ApiOkResponse({ type: WarehouseResponseDto })
  updateWarehouse(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Body() dto: UpdateWarehouseDto,
  ): Promise<WarehouseResponseDto> {
    return this.warehouseService.updateWarehouse(user.tenantId, warehouseId, dto);
  }

  // ── Zones ───────────────────────────────────────────────────────────────────

  @Get(':warehouseId/zones')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST, Role.WORKER)
  @ApiOperation({ summary: 'Список всех зон на складе' })
  @ApiParam({ name: 'warehouseId', type: String, format: 'uuid' })
  @ApiOkResponse({ type: [ZoneResponseDto] })
  listZones(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
  ): Promise<ZoneResponseDto[]> {
    return this.warehouseService.listZones(user.tenantId, warehouseId);
  }

  @Post(':warehouseId/zones')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN)
  @ApiOperation({ summary: 'Создать зону на складе' })
  @ApiParam({ name: 'warehouseId', type: String, format: 'uuid' })
  @ApiCreatedResponse({ type: ZoneResponseDto })
  createZone(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Body() dto: CreateZoneDto,
  ): Promise<ZoneResponseDto> {
    return this.warehouseService.createZone(user.tenantId, warehouseId, dto);
  }

  @Patch(':warehouseId/zones/:zoneId')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN)
  @ApiOperation({ summary: 'Изменить название и тип зоны' })
  @ApiParam({ name: 'warehouseId', type: String, format: 'uuid' })
  @ApiParam({ name: 'zoneId', type: String, format: 'uuid' })
  @ApiOkResponse({ type: ZoneResponseDto })
  updateZone(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Param('zoneId', ParseUUIDPipe) zoneId: string,
    @Body() dto: UpdateZoneDto,
  ): Promise<ZoneResponseDto> {
    return this.warehouseService.updateZone(user.tenantId, warehouseId, zoneId, dto);
  }

  @Delete(':warehouseId/zones/:zoneId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN)
  @ApiOperation({
    summary: 'Удалить пустую зону вместе с её ячейками',
    description: 'Отказ 409, если у ячеек зоны есть остатки, движения, задания или пересчёты.',
  })
  @ApiParam({ name: 'warehouseId', type: String, format: 'uuid' })
  @ApiParam({ name: 'zoneId', type: String, format: 'uuid' })
  deleteZone(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Param('zoneId', ParseUUIDPipe) zoneId: string,
  ): Promise<void> {
    return this.warehouseService.deleteZone(user.tenantId, warehouseId, zoneId);
  }

  // ── Cells (bulk) ─────────────────────────────────────────────────────────────

  @Post(':warehouseId/cells/bulk')
  @HttpCode(HttpStatus.CREATED)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN)
  @ApiOperation({
    summary: 'Массовое создание ячеек в зоне',
    description:
      'Создает до 1000 ячеек за одну транзакцию. ' +
      'Откатывает изменения целиком, если любая ячейка нарушает уникальность (код или штрихкод).',
  })
  @ApiParam({ name: 'warehouseId', type: String, format: 'uuid' })
  @ApiCreatedResponse({ type: BulkCreateCellsResponseDto })
  bulkCreateCells(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Body() dto: BulkCreateCellsDto,
  ): Promise<BulkCreateCellsResponseDto> {
    return this.warehouseService.bulkCreateCells(user.tenantId, warehouseId, dto);
  }

  // ── Cells by zone ───────────────────────────────────────────────────────────

  @Get(':warehouseId/zones/:zoneId/cells')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST, Role.WORKER)
  @ApiOperation({ summary: 'Список всех ячеек в зоне' })
  @ApiParam({ name: 'warehouseId', type: String, format: 'uuid' })
  @ApiParam({ name: 'zoneId', type: String, format: 'uuid' })
  @ApiOkResponse({ type: [CellResponseDto] })
  listCells(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Param('zoneId', ParseUUIDPipe) zoneId: string,
  ): Promise<CellResponseDto[]> {
    return this.warehouseService.listCellsByZone(user.tenantId, warehouseId, zoneId);
  }

  @Patch(':warehouseId/zones/:zoneId/cells')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN)
  @ApiOperation({
    summary: 'Размеры и пределы ячеек зоны',
    description: 'Меняет только переданные поля; null убирает ограничение.',
  })
  @ApiParam({ name: 'warehouseId', type: String, format: 'uuid' })
  @ApiParam({ name: 'zoneId', type: String, format: 'uuid' })
  updateCellLimits(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Param('zoneId', ParseUUIDPipe) zoneId: string,
    @Body() dto: UpdateCellLimitsDto,
  ): Promise<{ updated: number }> {
    return this.warehouseService.updateCellLimits(user.tenantId, warehouseId, zoneId, dto);
  }

  @Get(':warehouseId/cell-map')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST, Role.WORKER)
  @ApiOperation({ summary: 'Загрузка ячеек склада по текущим остаткам (только чтение)' })
  @ApiParam({ name: 'warehouseId', type: String, format: 'uuid' })
  cellMapOfWarehouse(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
  ): Promise<CellMapItem[]> {
    return this.cellMap.cellMap(user.tenantId, warehouseId);
  }
}
