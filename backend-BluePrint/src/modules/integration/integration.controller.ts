import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, JwtPayload } from '../../shared/decorators/current-user.decorator';
import { Public } from '../../shared/decorators/public.decorator';
import { Roles } from '../../shared/decorators/roles.decorator';
import { RolesGuard } from '../../shared/guards/roles.guard';
import { AllowWhenReadOnly } from '../../shared/subscription/subscription.decorators';
import { Role } from '../../shared/types/role.enum';
import { ApiKeyGuard, IntegrationRequest } from './api-key.guard';
import {
  CreateKeyDto,
  IntegrationOrderDto,
  LogQueryDto,
  OrderFeedQueryDto,
  StockQueryDto,
  UpsertProductsDto,
} from './integration.dto';
import { IntegrationKeysService } from './integration-keys.service';
import { IntegrationLogService } from './integration-log.service';
import { IntegrationService } from './integration.service';

/** Exchange with external systems. The contract is in docs/integration/API.md; integration.migrated.pg.spec.ts holds it. */
@ApiTags('integration')
@ApiHeader({ name: 'X-API-Key', required: true })
@Public()
@UseGuards(ApiKeyGuard)
@Controller('integration')
export class IntegrationController {
  constructor(private readonly service: IntegrationService) {}

  @Put('products')
  @ApiOperation({ summary: 'Создать или обновить товары по артикулу, до 500 за запрос' })
  products(@Req() req: IntegrationRequest, @Body() dto: UpsertProductsDto) {
    return this.service.upsertProducts(req.integration.tenantId, dto.items);
  }

  @Get('stock')
  @ApiOperation({ summary: 'Остатки по артикулам и складам' })
  stock(@Req() req: IntegrationRequest, @Query() q: StockQueryDto) {
    return this.service.stock(req.integration.tenantId, q);
  }

  @Post('orders')
  @ApiOperation({ summary: 'Передать заказ; повтор с тем же номером и составом ничего не создаёт' })
  async createOrder(
    @Req() req: IntegrationRequest,
    @Body() dto: IntegrationOrderDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const result = await this.service.createOrder(req.integration.tenantId, dto);
    res.status(result.created ? 201 : 200);
    return result;
  }

  @Get('orders')
  @ApiOperation({ summary: 'Лента изменений заказов' })
  orderFeed(@Req() req: IntegrationRequest, @Query() q: OrderFeedQueryDto) {
    return this.service.orderFeed(req.integration.tenantId, q);
  }

  @Get('orders/:number')
  @ApiOperation({ summary: 'Состояние заказа по номеру внешней системы' })
  order(@Req() req: IntegrationRequest, @Param('number') number: string) {
    return this.service.order(req.integration.tenantId, number);
  }
}

/** Keys give access to the whole organisation, so only its main administrator manages them; one limited to some warehouses is refused. */
@ApiTags('integration')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.SUPER_ADMIN)
@Controller('integration-keys')
export class IntegrationKeysController {
  constructor(
    private readonly keys: IntegrationKeysService,
    private readonly journal: IntegrationLogService,
  ) {}

  @Get()
  list(@CurrentUser() user: JwtPayload) {
    return this.keys.list(user.tenantId);
  }

  /** Exchange journal of the last 90 days. */
  @Get('log')
  log(@CurrentUser() user: JwtPayload, @Query() q: LogQueryDto) {
    return this.journal.list(user.tenantId, q);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  create(@CurrentUser() user: JwtPayload, @Body() dto: CreateKeyDto) {
    return this.keys.create(user.tenantId, user.sub, dto.name.trim(), dto.canWrite ?? false);
  }

  /** A leaked key still reads data when the subscription is read-only, so it can always be revoked. */
  @Delete(':id')
  @AllowWhenReadOnly()
  @HttpCode(204)
  revoke(@CurrentUser() user: JwtPayload, @Param('id', ParseUUIDPipe) id: string) {
    return this.keys.revoke(user.tenantId, id);
  }
}
