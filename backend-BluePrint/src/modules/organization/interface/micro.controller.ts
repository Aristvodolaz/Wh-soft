import {
  Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../../shared/decorators/current-user.decorator';
import { Roles } from '../../../shared/decorators/roles.decorator';
import { RolesGuard } from '../../../shared/guards/roles.guard';
import { Role } from '../../../shared/types/role.enum';
import { MicroStockService } from '../application/micro-stock.service';
import { CreateMicroProductDto, MicroStockDto } from './micro.dto';

const READ = [Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST, Role.WORKER];
const WRITE = [Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER];

/** Tenant and actor come from the verified token only. Role is checked again per operation in the service. */
@ApiTags('micro')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller('micro')
export class MicroController {
  constructor(private readonly micro: MicroStockService) {}

  @Get('summary')
  @Roles(...READ)
  @ApiOperation({ summary: 'Product count, low-stock count and recent operations' })
  summary(@CurrentUser() u: JwtPayload) {
    return this.micro.summary(u.tenantId);
  }

  @Get('products')
  @Roles(...READ)
  list(
    @CurrentUser() u: JwtPayload,
    @Query('search') search?: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    return this.micro.listProducts(u.tenantId, { search, limit: whole(limit), offset: whole(offset) });
  }

  @Get('products/:id')
  @Roles(...READ)
  get(@CurrentUser() u: JwtPayload, @Param('id', ParseUUIDPipe) id: string) {
    return this.micro.getProduct(u.tenantId, id);
  }

  @Post('products')
  @Roles(...WRITE)
  @ApiOperation({ summary: 'Create a product with an opening balance (idempotent)' })
  create(@CurrentUser() u: JwtPayload, @Body() dto: CreateMicroProductDto) {
    return this.micro.createProduct(u.tenantId, u.sub, dto);
  }

  @Post('products/:id/receive')
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE, Role.WORKER)
  receive(@CurrentUser() u: JwtPayload, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MicroStockDto) {
    return this.micro.receive(u.tenantId, u.sub, { ...dto, productId: id });
  }

  @Post('products/:id/issue')
  @HttpCode(HttpStatus.OK)
  @Roles(...WRITE)
  issue(@CurrentUser() u: JwtPayload, @Param('id', ParseUUIDPipe) id: string, @Body() dto: MicroStockDto) {
    return this.micro.issue(u.tenantId, u.sub, { ...dto, productId: id });
  }

  @Get('movements')
  @Roles(...READ)
  history(
    @CurrentUser() u: JwtPayload,
    @Query('productId', new ParseUUIDPipe({ optional: true })) productId?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.micro.history(u.tenantId, { productId, cursor, limit: whole(limit) });
  }
}

function whole(v?: string): number | undefined {
  const n = v === undefined ? NaN : Number(v);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}
