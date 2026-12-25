import {
  Body,
  Controller,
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
import { InventoryService } from '../../application/services/inventory.service';
import { CreateProductDto } from '../../application/dto/create-product.dto';
import { MoveInventoryDto, AdjustInventoryDto } from '../../application/dto/move-inventory.dto';
import { UpdateProductDto } from '../../application/dto/update-product.dto';
import {
  InventoryItemResponseDto,
  MovementPageDto,
  MovementResponseDto,
  ProductResponseDto,
  ScanResultDto,
} from '../../application/dto/inventory-response.dto';
import { ListPageDto } from '../../../../shared/dto/list-page.dto';

@ApiTags('inventory')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller('inventory')
export class InventoryController {
  constructor(private readonly inventoryService: InventoryService) {}

  // ── Products ────────────────────────────────────────────────────────────────

  @Get('products')
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'Список всех товаров в каталоге организации' })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiOkResponse({ type: ListPageDto })
  listProducts(
    @CurrentUser() user: JwtPayload,
    @Query('search') search?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<{ items: ProductResponseDto[]; nextCursor: string | null }> {
    return this.inventoryService.listProducts(user.tenantId, {
      search,
      cursor,
      limit: wholeLimit(limit),
    });
  }

  @Post('products')
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Создать новый товар в каталоге организации' })
  @ApiCreatedResponse({ type: ProductResponseDto })
  createProduct(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateProductDto,
  ): Promise<ProductResponseDto> {
    return this.inventoryService.createProduct(user.tenantId, dto);
  }

  @Get('products/:productId')
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST, Role.WORKER)
  @ApiOperation({ summary: 'Получить данные о товаре по ID' })
  @ApiParam({ name: 'productId', type: String })
  @ApiOkResponse({ type: ProductResponseDto })
  getProduct(
    @CurrentUser() user: JwtPayload,
    @Param('productId', ParseUUIDPipe) productId: string,
  ): Promise<ProductResponseDto> {
    return this.inventoryService.getProduct(user.tenantId, productId);
  }

  @Patch('products/:productId')
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Обновить данные товара' })
  @ApiParam({ name: 'productId', type: String })
  @ApiOkResponse({ type: ProductResponseDto })
  updateProduct(
    @CurrentUser() user: JwtPayload,
    @Param('productId', ParseUUIDPipe) productId: string,
    @Body() dto: UpdateProductDto,
  ): Promise<ProductResponseDto> {
    return this.inventoryService.updateProduct(user.tenantId, productId, dto);
  }

  // ── Inventory items ─────────────────────────────────────────────────────────

  @Get()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'Список остатков (inventory items) для склада' })
  @ApiQuery({ name: 'warehouseId', type: String, required: true })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiOkResponse({ type: ListPageDto })
  listInventory(
    @CurrentUser() user: JwtPayload,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Query('search') search?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<{ items: InventoryItemResponseDto[]; nextCursor: string | null }> {
    return this.inventoryService.listInventory(user.tenantId, warehouseId, {
      search,
      cursor,
      limit: wholeLimit(limit),
    });
  }

  @Get('movements')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST, Role.WORKER)
  @ApiOperation({ summary: 'Журнал проведённых движений склада' })
  @ApiQuery({ name: 'warehouseId', required: true })
  @ApiQuery({ name: 'inventoryItemId', required: false })
  @ApiQuery({ name: 'type', required: false })
  @ApiQuery({ name: 'productId', required: false })
  @ApiQuery({ name: 'performedBy', required: false, description: 'Employee (user id)' })
  @ApiQuery({
    name: 'zoneId',
    required: false,
    description: 'Zone of the source or the destination cell',
  })
  @ApiQuery({ name: 'start', required: false, description: 'First local day, YYYY-MM-DD' })
  @ApiQuery({ name: 'end_exclusive', required: false, description: 'Local day after the last one' })
  @ApiQuery({ name: 'timezone', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiOkResponse({ type: MovementPageDto })
  listMovements(
    @CurrentUser() user: JwtPayload,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Query('inventoryItemId', new ParseUUIDPipe({ optional: true })) inventoryItemId?: string,
    @Query('type') type?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('productId', new ParseUUIDPipe({ optional: true })) productId?: string,
    @Query('performedBy', new ParseUUIDPipe({ optional: true })) performedBy?: string,
    @Query('zoneId', new ParseUUIDPipe({ optional: true })) zoneId?: string,
    @Query('start') start?: string,
    @Query('end_exclusive') endExclusive?: string,
    @Query('timezone') timezone?: string,
  ): Promise<MovementPageDto> {
    const parsed = limit === undefined ? undefined : Number(limit);
    return this.inventoryService.listMovements(user.tenantId, {
      warehouseId,
      inventoryItemId,
      type,
      productId,
      performedBy,
      zoneId,
      start,
      endExclusive,
      timezone: timezone || undefined,
      cursor,
      limit: parsed !== undefined && Number.isInteger(parsed) ? parsed : undefined,
    });
  }

  // ── Scan ─────────────────────────────────────────────────────────────────────

  @Get('scan')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST, Role.WORKER)
  @ApiOperation({
    summary: 'Сканирование штрихкода',
    description:
      'Распознает сканированный штрихкод как товар (EAN/UPC) или как ячейку. ' +
      'Возвращает информацию о текущих остатках для найденного объекта.',
  })
  @ApiQuery({ name: 'barcode', type: String, required: true, example: '5901234123457' })
  @ApiQuery({ name: 'warehouseId', type: String, required: true })
  @ApiOkResponse({ type: ScanResultDto })
  scan(
    @CurrentUser() user: JwtPayload,
    @Query('barcode') barcode: string,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
  ): Promise<ScanResultDto> {
    return this.inventoryService.scan(user.tenantId, barcode, warehouseId);
  }

  // ── Move ──────────────────────────────────────────────────────────────────────

  @Post('move')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER)
  @ApiOperation({
    summary: 'Перемещение остатков между ячейками',
    description:
      'Атомарно переводит сток из одной ячейки в другую. ' +
      'Регистрирует завершенное перемещение и создает событие `inventory.moved`. ' +
      'Запрос отклоняется, если на источнике недостаточно доступного остатка.',
  })
  @ApiOkResponse({ type: MovementResponseDto })
  move(
    @CurrentUser() user: JwtPayload,
    @Body() dto: MoveInventoryDto,
  ): Promise<MovementResponseDto> {
    return this.inventoryService.move(user.tenantId, user.sub, dto);
  }

  @Post('adjust')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Корректировка фактического остатка' })
  adjust(
    @CurrentUser() user: JwtPayload,
    @Body() dto: AdjustInventoryDto,
  ): Promise<{ before: number; after: number }> {
    return this.inventoryService.adjust(user.tenantId, user.sub, dto);
  }
}

function wholeLimit(limit?: string): number | undefined {
  if (limit === undefined) return undefined;
  const parsed = Number(limit);
  return Number.isInteger(parsed) ? parsed : undefined;
}
