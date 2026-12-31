import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../../shared/decorators/current-user.decorator';
import { Roles } from '../../../shared/decorators/roles.decorator';
import { WarehouseSelfScoped } from '../../../shared/decorators/warehouse-self-scoped.decorator';
import { RolesGuard } from '../../../shared/guards/roles.guard';
import { Role } from '../../../shared/types/role.enum';
import { MicroStockService } from '../application/micro-stock.service';
import { MicroZonesService } from '../application/micro-zones.service';
import { MicroAnalysisService } from '../application/micro-analysis.service';
import {
  AddMicroRacksDto,
  CreateMicroProductDto,
  CreateMicroZoneDto,
  MicroStockDto,
} from './micro.dto';

const READ = [Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST, Role.WORKER];
const WRITE = [Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER];

/** Tenant and actor come from the verified token only. Role is checked again per operation in the service. */
@ApiTags('micro')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller('micro')
export class MicroController {
  constructor(
    private readonly micro: MicroStockService,
    private readonly zones: MicroZonesService,
    private readonly analysis: MicroAnalysisService,
  ) {}

  @Get('zones')
  @WarehouseSelfScoped()
  @Roles(...READ)
  @ApiOperation({ summary: 'Storage zones with product counts' })
  listZones(@CurrentUser() u: JwtPayload) {
    return this.zones.list(u.tenantId, u.read_warehouses);
  }

  @Post('zones')
  @WarehouseSelfScoped()
  @Roles(...WRITE)
  @ApiOperation({ summary: 'Create a storage zone (one stock cell is created with it)' })
  createZone(@CurrentUser() u: JwtPayload, @Body() dto: CreateMicroZoneDto) {
    return this.zones.create(u.tenantId, dto.name, dto.code, u.read_warehouses);
  }

  @Get('zones/:zoneId/cells')
  @WarehouseSelfScoped()
  @Roles(...READ)
  @ApiOperation({ summary: 'Addressed cells of a zone (rack, level, place)' })
  listCells(@CurrentUser() u: JwtPayload, @Param('zoneId', ParseUUIDPipe) zoneId: string) {
    return this.zones.cells(u.tenantId, zoneId, u.read_warehouses);
  }

  @Post('zones/:zoneId/racks')
  @WarehouseSelfScoped()
  @Roles(...WRITE)
  @ApiOperation({ summary: 'Add racks with levels to a zone and number their cells' })
  addRacks(
    @CurrentUser() u: JwtPayload,
    @Param('zoneId', ParseUUIDPipe) zoneId: string,
    @Body() dto: AddMicroRacksDto,
  ) {
    return this.zones.addRacks(
      u.tenantId,
      zoneId,
      dto.racks,
      dto.levels,
      dto.cellsPerLevel,
      u.read_warehouses,
    );
  }

  @Get('analysis/abc-xyz')
  @WarehouseSelfScoped()
  @Roles(...READ)
  @ApiOperation({
    summary: 'ABC/XYZ classification of products by outbound demand over the last 12 weeks',
  })
  abcXyz(@CurrentUser() u: JwtPayload) {
    return this.analysis.abcXyz(u.tenantId, u.read_warehouses);
  }

  @Get('summary')
  @WarehouseSelfScoped()
  @Roles(...READ)
  @ApiOperation({ summary: 'Product count, low-stock count and recent operations' })
  summary(@CurrentUser() u: JwtPayload) {
    return this.micro.summary(u.tenantId, u.read_warehouses);
  }

  @Get('products')
  @WarehouseSelfScoped()
  @Roles(...READ)
  list(
    @CurrentUser() u: JwtPayload,
    @Query('search') search?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.micro.listProducts(
      u.tenantId,
      { search, limit: whole(limit), offset: whole(offset) },
      u.read_warehouses,
    );
  }

  @Get('products/:id')
  @WarehouseSelfScoped()
  @Roles(...READ)
  get(@CurrentUser() u: JwtPayload, @Param('id', ParseUUIDPipe) id: string) {
    return this.micro.getProduct(u.tenantId, id, u.read_warehouses);
  }

  @Post('products')
  @WarehouseSelfScoped()
  @Roles(...WRITE)
  @ApiOperation({ summary: 'Create a product with an opening balance (idempotent)' })
  create(@CurrentUser() u: JwtPayload, @Body() dto: CreateMicroProductDto) {
    return this.micro.createProduct(u.tenantId, u.sub, dto, u.read_warehouses);
  }

  @Post('products/:id/receive')
  @WarehouseSelfScoped()
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE, Role.WORKER)
  receive(
    @CurrentUser() u: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MicroStockDto,
  ) {
    return this.micro.receive(u.tenantId, u.sub, { ...dto, productId: id }, u.read_warehouses);
  }

  @Post('products/:id/issue')
  @WarehouseSelfScoped()
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE)
  issue(
    @CurrentUser() u: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MicroStockDto,
  ) {
    return this.micro.issue(u.tenantId, u.sub, { ...dto, productId: id }, u.read_warehouses);
  }

  @Get('movements')
  @WarehouseSelfScoped()
  @Roles(...READ)
  history(
    @CurrentUser() u: JwtPayload,
    @Query('productId', new ParseUUIDPipe({ optional: true })) productId?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.micro.history(
      u.tenantId,
      { productId, cursor, limit: whole(limit) },
      u.read_warehouses,
    );
  }
}

function whole(v?: string): number | undefined {
  const n = v === undefined ? NaN : Number(v);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}
