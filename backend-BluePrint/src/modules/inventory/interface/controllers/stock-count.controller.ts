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
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import { Roles } from '../../../../shared/decorators/roles.decorator';
import { RolesGuard } from '../../../../shared/guards/roles.guard';
import { Role } from '../../../../shared/types/role.enum';
import {
  CreateStockCountDto,
  RecordStockCountDto,
  StockCountCommandDto,
  StockCountDetailsDto,
  StockCountDto,
} from '../../application/dto/stock-count.dto';
import { StockCountService } from '../../application/services/stock-count.service';

@ApiTags('inventory')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller('inventory/counts')
export class StockCountController {
  constructor(private readonly counts: StockCountService) {}

  @Get()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'Ведомости пересчёта склада' })
  @ApiOkResponse({ type: [StockCountDto] })
  list(
    @CurrentUser() user: JwtPayload,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
  ): Promise<StockCountDto[]> {
    return this.counts.list(user.tenantId, warehouseId);
  }

  @Post()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Открыть ведомость: снимок остатков склада или зоны' })
  create(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateStockCountDto,
  ): Promise<StockCountDetailsDto> {
    return this.counts.create(user.tenantId, user.sub, dto);
  }

  @Get(':countId')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'Ведомость со строками' })
  get(
    @CurrentUser() user: JwtPayload,
    @Param('countId', ParseUUIDPipe) countId: string,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
  ): Promise<StockCountDetailsDto> {
    return this.counts.get({ tenantId: user.tenantId, warehouseId, countId });
  }

  @Post(':countId/entries')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Записать пересчитанные количества. Остатки не меняются' })
  record(
    @CurrentUser() user: JwtPayload,
    @Param('countId', ParseUUIDPipe) countId: string,
    @Body() dto: RecordStockCountDto,
  ): Promise<StockCountDetailsDto> {
    return this.counts.record(
      { tenantId: user.tenantId, warehouseId: dto.warehouseId, countId },
      user.sub,
      dto.entries,
    );
  }

  @Post(':countId/close')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Закрыть ведомость: провести расхождения корректировками' })
  close(
    @CurrentUser() user: JwtPayload,
    @Param('countId', ParseUUIDPipe) countId: string,
    @Body() dto: StockCountCommandDto,
  ): Promise<StockCountDetailsDto> {
    return this.counts.close(
      { tenantId: user.tenantId, warehouseId: dto.warehouseId, countId },
      user.sub,
    );
  }

  @Post(':countId/cancel')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Отменить ведомость без изменения остатков' })
  cancel(
    @CurrentUser() user: JwtPayload,
    @Param('countId', ParseUUIDPipe) countId: string,
    @Body() dto: StockCountCommandDto,
  ): Promise<StockCountDetailsDto> {
    return this.counts.cancel(
      { tenantId: user.tenantId, warehouseId: dto.warehouseId, countId },
      user.sub,
    );
  }
}
